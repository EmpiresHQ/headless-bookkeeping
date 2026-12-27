import { useEffect, useRef, useState } from 'react';
import type { ExpenseDetail } from '../api';
import { isSameSession, sessionStamp, type SessionStamp } from '../auth';
import { Button } from '../ui/Button';
import type { EuVatFacts } from './taxFacts';
import {
  suggestExpenseTaxFacts,
  type SuggestedTaxField,
  type TaxFactSuggestion,
  type TaxSuggestions,
} from './taxSuggestions';

const LABELS: Record<SuggestedTaxField, string> = {
  recipientStatus: 'Recipient status',
  receivingEstablishmentCountry: 'Receiving establishment country',
  supplyType: 'Supply type',
};
const ORGANIZATION_FIELDS: Record<string, string> = {
  name: 'Organization name',
  country: 'Organization country',
  vat_registered: 'VAT registration status',
  vat_registration_kind: 'VAT registration kind',
  vat_registration_number: 'VAT registration number',
  registry_code: 'Registry code',
  org_type: 'Legal form',
};
function valueLabel(value: string | boolean): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return (
    (
      {
        taxable_business: 'Taxable business',
        non_taxable: 'Non-taxable recipient',
        goods: 'Goods',
        services: 'Services',
      } as Record<string, string>
    )[value] ?? value
  );
}
export function canSuggest(
  facts: EuVatFacts,
  field: SuggestedTaxField,
): boolean {
  return (
    facts[field] === undefined ||
    (field === 'recipientStatus' && facts[field] === 'unknown')
  );
}

/** Suggestions are ephemeral review material. Fetching never edits the form;
 * confirming changes the local draft only, and Save records the confirmation. */
export function TaxFactSuggestions({
  detail,
  facts,
  open,
  onConfirm,
}: {
  detail: ExpenseDetail;
  facts: EuVatFacts;
  open: boolean;
  onConfirm: (suggestion: TaxFactSuggestion) => void;
}) {
  const key = JSON.stringify(detail);
  const live = useRef({ key, open });
  live.current = { key, open };
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  const [state, setState] = useState<{
    key: string;
    session: SessionStamp;
    pending?: boolean;
    response?: TaxSuggestions;
    error?: string;
  } | null>(null);
  const current =
    state?.key === key && isSameSession(state.session) ? state : null;
  const missing = (Object.keys(LABELS) as SuggestedTaxField[]).some((field) =>
    canSuggest(facts, field),
  );
  async function request() {
    if (!open || current?.pending) return;
    const requestId = ++sequence.current;
    const session = sessionStamp();
    const active = () =>
      sequence.current === requestId &&
      live.current.key === key &&
      live.current.open &&
      isSameSession(session);
    setState({ key, session, pending: true });
    try {
      const response = await suggestExpenseTaxFacts(detail.id);
      if (!active()) return;
      const fields = [
        'id',
        'document_id',
        'supplier_id',
        'category',
        'gross_amount',
        'vat_amount',
        'currency',
        'tax_point_date',
        'status',
        'service_place_rule',
        'place_of_supply_country',
        'eu_vat_facts',
      ] as const;
      if (
        response.suggestions.length > 0 &&
        (!response.expenseContext ||
          fields.some(
            (field) =>
              JSON.stringify(response.expenseContext?.[field] ?? null) !==
              JSON.stringify(detail[field] ?? null),
          ))
      ) {
        setState({
          key,
          session,
          error:
            'The saved facts differ from this open form. Reload the expense before requesting suggestions again.',
        });
        return;
      }
      setState({ key, session, response });
    } catch (cause) {
      if (active())
        setState({
          key,
          session,
          error:
            cause instanceof Error
              ? cause.message
              : 'Suggestions could not be loaded. Try again.',
        });
    }
  }
  const suggestions = current?.response?.suggestions.filter((s) =>
    canSuggest(facts, s.field),
  );
  return (
    <section
      aria-label="Suggested tax facts"
      className="space-y-3 rounded-xl border border-line bg-tint p-3"
    >
      <div>
        <p className="text-sm font-semibold">
          Fill missing facts from your records
        </p>
        <p className="mt-1 text-xs text-ink-2">
          Review suggestions from the source document and organization details.
          Confirm only what applies to this purchase, then save.
        </p>
      </div>
      {missing && (
        <Button
          variant="secondary"
          busy={Boolean(current?.pending)}
          onClick={() => void request()}
        >
          {current?.pending
            ? 'Reading document and organization…'
            : 'Suggest missing facts'}
        </Button>
      )}
      {current?.error && (
        <p role="alert" className="text-sm text-err">
          {current.error}
        </p>
      )}
      {suggestions?.map((s) => (
        <article
          key={s.field}
          className="space-y-2 rounded-lg border border-line bg-surface p-3 text-sm [overflow-wrap:anywhere]"
        >
          <p className="font-semibold">
            {LABELS[s.field]}: {valueLabel(s.value)}
          </p>
          <p>{s.reason}</p>
          <ul className="space-y-1 text-xs text-ink-2">
            {s.evidence.map((e, i) => (
              <li key={i}>
                {e.source === 'document' ? 'Document: ' : 'Organization: '}
                <span>
                  {e.source === 'organization'
                    ? `${ORGANIZATION_FIELDS[e.reference] ?? e.reference}: ${current?.response?.organizationEvidence?.[e.reference] === undefined ? 'Not available' : valueLabel(current.response.organizationEvidence[e.reference])}`
                    : e.reference}
                </span>
              </li>
            ))}
          </ul>
          <Button
            variant="secondary"
            aria-label={`Confirm ${LABELS[s.field]}: ${valueLabel(s.value)}`}
            onClick={() =>
              onConfirm({
                ...s,
                evidence: s.evidence.map((e) =>
                  e.source === 'organization'
                    ? {
                        ...e,
                        reference: `${e.reference}=${String(current?.response?.organizationEvidence?.[e.reference] ?? 'not available')}`,
                      }
                    : e,
                ),
              })
            }
          >
            Confirm this value
          </Button>
        </article>
      ))}
      {current?.response && suggestions?.length === 0 && (
        <p role="status" className="text-sm text-ink-2">
          {current.response.suggestions.length > 0
            ? 'No remaining suggestions for empty fields. Review your changes and save.'
            : (current.response.unavailableReason ??
              'No supported suggestions found. Check the source document and record the missing facts below.')}
        </p>
      )}
    </section>
  );
}

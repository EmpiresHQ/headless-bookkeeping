import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { updateExpenseDraft, type ExpenseDetail } from '../api';
import { usePendingOperation } from '../lib/pendingOperation';
import { useUnsavedChanges } from '../lib/unsavedChanges';
import { invalidateBooks } from '../queries/books';
import { Button } from '../ui/Button';
import { Field, PendingFieldset, SelectInput, TextInput } from '../ui/Form';
import { Sheet } from '../ui/Sheet';
import { toastOk } from '../ui/toast';
import type { EuVatFacts } from './taxFacts';

const COUNTRIES = [
  ['receivingEstablishmentCountry', 'Receiving establishment country'],
  ['supplierEstablishmentCountry', 'Supplier establishment country'],
  ['goodsDestinationCountry', 'Goods destination country'],
] as const;
const BOOLEANS = [
  [
    'supplierNonEstablishedInPlace',
    'Supplier is not established at the place of supply',
  ],
  ['businessPurpose', 'Purchase is for business purposes'],
  ['buyerEvidence', 'Evidence identifies this business as the buyer'],
  ['importVatEvidence', 'Import VAT evidence is recorded'],
] as const;
const SUPPLY = [
  ['goods', 'Goods'],
  ['services', 'Services'],
] as const;
const RECIPIENT = [
  ['taxable_business', 'Taxable business'],
  ['non_taxable', 'Non-taxable recipient'],
  ['unknown', 'Unknown'],
] as const;
const MOVEMENT = [
  ['domestic', 'Domestic'],
  ['intra_community', 'Between EU member states'],
  ['import', 'Import'],
] as const;
const TREATMENT = [
  ['foreign_vat', 'Foreign VAT'],
  ['zero_rated', 'Zero-rated'],
  ['exempt', 'Exempt'],
  ['outside_scope', 'Outside scope'],
] as const;
const EDITED = new Set<string>([
  ...COUNTRIES.map(([key]) => key),
  ...BOOLEANS.map(([key]) => key),
  'supplyType',
  'recipientStatus',
  'goodsMovement',
  'documentTaxTreatment',
]);

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | undefined;
  options: readonly (readonly [T, string])[];
  onChange: (value: T | undefined) => void;
}) {
  return (
    <Field label={label}>
      <SelectInput
        aria-label={label}
        value={value ?? ''}
        onChange={(event) =>
          onChange(options.find(([key]) => key === event.target.value)?.[0])
        }
      >
        <option value="">Not recorded</option>
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </SelectInput>
    </Field>
  );
}

/** Each opening captures the current saved facts. Unrepresented evidence and
 * special-case fields survive edits; empty controls remove only their own key. */
export function TaxFactsSheet({
  detail,
  open,
  onOpenChange,
}: {
  detail: ExpenseDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const [baseline] = useState<EuVatFacts>(() => ({ ...detail.eu_vat_facts }));
  const [facts, setFacts] = useState(baseline);
  const [error, setError] = useState<string | null>(null);
  const op = usePendingOperation('Save tax facts');
  const editable = detail.status === 'draft' || detail.status === 'pending';
  const guard = useUnsavedChanges({
    label: 'Tax facts',
    values: facts,
    baseline,
    active: open && editable,
  });
  const countryErrors = Object.fromEntries(
    COUNTRIES.map(([key]) => [
      key,
      facts[key] !== undefined && !/^[A-Z]{2}$/.test(facts[key])
        ? 'Use a 2-letter country code, e.g. EE'
        : null,
    ]),
  );
  const valid = Object.values(countryErrors).every((value) => value === null);
  const extra = Object.keys(baseline).filter((key) => !EDITED.has(key));
  function setFact<K extends keyof EuVatFacts>(key: K, value: EuVatFacts[K]) {
    setFacts((current) => {
      const next = { ...current };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  }
  function save() {
    if (!editable || !valid) return;
    const started = op.run(
      async (ctx) => {
        await updateExpenseDraft(detail.id, { eu_vat_facts: facts });
        ctx.check();
        await invalidateBooks(qc);
      },
      {
        onSuccess: () => {
          guard.release();
          toastOk('Tax facts saved — preview the entries again');
          onOpenChange(false);
        },
        onError: (cause) =>
          setError(cause instanceof Error ? cause.message : String(cause)),
      },
    );
    if (started) setError(null);
  }
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Tax facts"
      guard={guard}
      busy={op.pending}
    >
      <PendingFieldset pending={op.pending} status="Saving tax facts…">
        <div className="space-y-4 px-4 pb-6">
          <p className="text-sm text-ink-2">
            Record facts from the document or an explicit confirmation. Leave
            unknown facts unrecorded. Tax treatment is checked before posting.
          </p>
          {detail.status === 'pending' && (
            <p className="text-sm text-ink-2">
              Saving changes returns this expense to draft and replaces its
              pending approval.
            </p>
          )}
          {!editable && (
            <p role="status">This expense can no longer be edited.</p>
          )}
          <fieldset disabled={!editable} className="min-w-0 space-y-4">
            <Choice
              label="Supply type"
              value={facts.supplyType}
              options={SUPPLY}
              onChange={(value) => setFact('supplyType', value)}
            />
            <Choice
              label="Recipient status"
              value={facts.recipientStatus}
              options={RECIPIENT}
              onChange={(value) => setFact('recipientStatus', value)}
            />
            {COUNTRIES.map(([key, label]) => (
              <Field key={key} label={label} error={countryErrors[key]}>
                <TextInput
                  value={facts[key] ?? ''}
                  maxLength={2}
                  autoCapitalize="characters"
                  onChange={(event) =>
                    setFact(
                      key,
                      event.target.value.trim().toUpperCase() || undefined,
                    )
                  }
                />
              </Field>
            ))}
            {BOOLEANS.map(([key, label]) => (
              <Field key={key} label={label}>
                <SelectInput
                  aria-label={label}
                  value={
                    facts[key] === undefined ? '' : facts[key] ? 'yes' : 'no'
                  }
                  onChange={(event) =>
                    setFact(
                      key,
                      event.target.value === ''
                        ? undefined
                        : event.target.value === 'yes',
                    )
                  }
                >
                  <option value="">Not recorded</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </SelectInput>
              </Field>
            ))}
            <Choice
              label="Goods movement"
              value={facts.goodsMovement}
              options={MOVEMENT}
              onChange={(value) => setFact('goodsMovement', value)}
            />
            <Choice
              label="Tax treatment stated on document"
              value={facts.documentTaxTreatment}
              options={TREATMENT}
              onChange={(value) => setFact('documentTaxTreatment', value)}
            />
          </fieldset>
          {extra.length > 0 && (
            <p className="text-sm text-ink-2">
              Additional recorded facts are preserved: {extra.join(', ')}.
            </p>
          )}
          {error !== null && (
            <p role="alert" className="text-sm text-err">
              {error}
            </p>
          )}
          <Button
            className="min-h-11 w-full"
            busy={op.pending}
            disabled={!editable || !valid || !guard.dirty}
            onClick={save}
          >
            Save tax facts
          </Button>
        </div>
      </PendingFieldset>
    </Sheet>
  );
}

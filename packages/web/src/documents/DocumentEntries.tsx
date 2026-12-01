import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { HttpError, isSameSession, sessionStamp } from '../auth';
import { fmtCents } from '../api';
import { todayIso } from '../reference/api';
import { useAccounts, useVatCodes } from '../reference/queries';
import { useOrganization } from '../queries/settings';
import { getPostedEntry, postedEntryKeys } from '../books/postedEntry';
import {
  fenceOf,
  previewTaxEntries,
  type PreviewFence,
  type TaxPreviewObjectType,
  type TaxPreviewProjection,
} from '../books/taxPreview';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { SkeletonRows } from '../ui/Feedback';
import { LoadError } from '../ui/LoadError';

/**
 * The document's ENTRIES (packet 09b) — a reusable, READ-ONLY workspace
 * section.
 *
 * - draft/pending: an EXPLICIT "Preview entries" action projects the SAVED
 *   facts through the server's safe endpoint. Nothing is fetched on mount and
 *   nothing is recomputed per keystroke. Unsaved edits must be saved first. A
 *   projection is not a Voucher, an approval or a reservation.
 * - posted/reversed: the entry the document names (`voucher_id`, ADR-0045) is
 *   READ from GET /api/vouchers/:id and shown as immutable history — never
 *   recalculated through today's plugin rules.
 *
 * Any change to the saved object (same id included) or to the session drops a
 * shown or in-flight projection, so a stale answer is never presented as
 * current. A dropped projection says why, and a typed 409 asks the screen to
 * reload the document.
 */

const MONEY = (cents: number, currency: string | null) =>
  currency === null
    ? `${fmtCents(cents)} (currency not recorded)`
    : `${fmtCents(cents)} ${currency === 'EUR' ? '€' : currency}`;

const ENTRIES_NOTICE =
  'Projection of the saved facts. It is not a voucher, an approval or a ' +
  'reservation: posting runs its own rules, policy, approvals and period ' +
  'checks again.';

/**
 * The fact names the TAX-FACTS form actually EDITS, per document type. A
 * backend refusal may name a rule or an unsupported national treatment under
 * the same prefix — those are not fields, and no button pretends otherwise.
 * `evidence` is deliberately absent: the sheet only PRESERVES recorded
 * evidence, it has no evidence editor, so it would be a dead end.
 */
const TAX_FACT_TARGETS: Record<
  TaxPreviewObjectType,
  { taxFacts: ReadonlySet<string> }
> = {
  expense: {
    taxFacts: new Set([
      'supplyType',
      'recipientStatus',
      'receivingEstablishmentCountry',
      'supplierEstablishmentCountry',
      'goodsDestinationCountry',
      'departureCountry',
      'supplierNonEstablishedInPlace',
      'route',
      'transportDistanceByCountry',
      'hireDays',
      'vehicleKind',
      'attendance',
      'onboard',
      'onboardIntraCommunity',
      'transportMode',
      'internationalJourney',
      'specialCase',
      'goodsMovement',
      'importVatEvidence',
      'documentTaxTreatment',
      'businessPurpose',
      'buyerEvidence',
    ]),
  },
  // A sale has no tax-facts form: its document facts live in Edit draft.
  sales_invoice: { taxFacts: new Set() },
};

/** The two typed 409s: the screen must reload the document (packet 09b M2). */
const STALE_CODES = new Set([
  'tax_preview_facts_moved',
  'tax_preview_status_unsupported',
]);

/** The message without the transport prefix ("422 Unprocessable Entity: "). */
function humanMessage(message: string): string {
  return message.replace(/^\d{3}[^:]*:\s*/, '');
}

interface ShownProjection {
  identity: string;
  version: string;
  stamp: ReturnType<typeof sessionStamp>;
  data: TaxPreviewProjection;
}

export interface DocumentEntriesProps {
  type: TaxPreviewObjectType;
  objectId: number;
  /** The object's stored status: draft/pending project; posted/reversed read. */
  status: string;
  /**
   * A JSON-safe snapshot of the SAVED facts the projection depends on. Any
   * different value invalidates a shown projection immediately.
   */
  version: unknown;
  /** The document's posted entry id, when it has one (read-only). */
  voucherId: number | null;
  /** The recorded counterparty id, for a DIRECT entity link. */
  counterpartyId?: number | null;
  /**
   * Opens the draft-editing form (Edit draft). Used for the document facts it
   * actually edits: place of supply, amounts, counterparty, invoice identity.
   */
  onEditFacts?: () => void;
  /** Label for the draft-editing action (default 'Edit draft facts'). */
  factsActionLabel?: string;
  /**
   * Opens the EXPENSE tax-facts form (eu_vat_facts only). Kept separate: the
   * edit sheet edits place-of-supply facts, not the EU VAT facts.
   */
  onOpenTaxFacts?: () => void;
  /** The document has a pending operation: preview waits while it runs. */
  busy?: boolean;
  /** Typed stale refusals ask the screen to re-read the document. */
  onStale?: () => void;
}

export function DocumentEntries({
  type,
  objectId,
  status,
  version,
  voucherId,
  counterpartyId = null,
  onEditFacts,
  factsActionLabel = 'Edit draft facts',
  onOpenTaxFacts,
  busy = false,
  onStale,
}: DocumentEntriesProps) {
  const previewable = status === 'draft' || status === 'pending';
  // Only a POSTED (or corrected) object has an immutable ledger entry. Any
  // other status is neither previewable nor posted, and is said as that.
  const hasPostedEntry = status === 'posted' || status === 'reversed';
  return (
    <section aria-label="Entries">
      <h3 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2">
        {hasPostedEntry ? 'Posted entry' : 'Entries'}
      </h3>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        {previewable ? (
          <PreviewPanel
            type={type}
            objectId={objectId}
            fence={fenceOf(type, objectId, version)}
            counterpartyId={counterpartyId}
            onEditFacts={onEditFacts}
            factsActionLabel={factsActionLabel}
            onOpenTaxFacts={onOpenTaxFacts}
            busy={busy}
            onStale={onStale}
          />
        ) : hasPostedEntry && voucherId !== null ? (
          <PostedEntryPanel voucherId={voucherId} status={status} />
        ) : hasPostedEntry ? (
          <MissingLedgerNote />
        ) : (
          <UnavailableNote status={status} />
        )}
      </div>
    </section>
  );
}

/** Posted/reversed object without a ledger id: said, never faked as empty. */
function MissingLedgerNote() {
  return (
    <div className="space-y-1 px-3.5 py-3 text-[12px] text-ink-2">
      <p className="font-semibold text-ink">
        No posted entry is linked to this document.
      </p>
      <p>
        The ledger read carries no entry id for this document. Nothing is
        reconstructed here — reopen the document, or ask your bookkeeper to
        check the ledger link.
      </p>
    </div>
  );
}

/** A status with no entries view at all — never labelled "posted". */
function UnavailableNote({ status }: { status: string }) {
  return (
    <div className="space-y-1 px-3.5 py-3 text-[12px] text-ink-2">
      <p className="font-semibold text-ink">
        {`This document is ${status} — no entries view applies.`}
      </p>
      <p>
        Entries can be previewed for a draft or pending document; a posted or
        corrected document shows its immutable posted entry. Nothing is
        reconstructed for this state.
      </p>
    </div>
  );
}

// ── Draft/pending: explicit projection of the saved facts ──────────────────

function PreviewPanel({
  type,
  objectId,
  fence,
  counterpartyId,
  onEditFacts,
  factsActionLabel,
  onOpenTaxFacts,
  busy,
  onStale,
}: {
  type: TaxPreviewObjectType;
  objectId: number;
  fence: PreviewFence;
  counterpartyId: number | null;
  onEditFacts?: () => void;
  factsActionLabel: string;
  onOpenTaxFacts?: () => void;
  busy: boolean;
  onStale?: () => void;
}) {
  const [shown, setShown] = useState<ShownProjection | null>(null);
  const [pendingFence, setPendingFence] = useState<string | null>(null);
  const [failure, setFailure] = useState<{
    fence: string;
    error: Error;
  } | null>(null);
  // The projection was dropped because the saved facts were re-read (not by a
  // fresh action): say so instead of leaving an unexplained empty panel.
  const [reloaded, setReloaded] = useState<ReturnType<
    typeof sessionStamp
  > | null>(null);
  // The fence of the last request (in flight or answered). When it no longer
  // matches the current saved facts, nothing of it is retained — result OR
  // guidance — and a same-document move is explained.
  const [activity, setActivity] = useState<{
    identity: string;
    version: string;
    stamp: ReturnType<typeof sessionStamp>;
  } | null>(null);
  const fenceRef = useRef(fence);
  fenceRef.current = fence;
  const fenceKey = `${fence.identity}|${fence.version}`;

  const current =
    shown !== null &&
    shown.identity === fence.identity &&
    shown.version === fence.version &&
    isSameSession(shown.stamp)
      ? shown
      : null;
  const activityLive = activity !== null && isSameSession(activity.stamp);
  const pending = activityLive && pendingFence === fenceKey;
  const currentFailure =
    activityLive && failure?.fence === fenceKey ? failure.error : null;

  // ANY output of an earlier facts version is dropped the moment the saved
  // facts move (a re-read, a focus refetch, an invalidation). A same-document
  // move says why; a different document or session resets the explanation.
  useEffect(() => {
    if (activity === null) return;
    if (
      activity.identity === fence.identity &&
      activity.version === fence.version
    ) {
      return;
    }
    const sameDocument = activity.identity === fence.identity;
    setActivity(null);
    setShown(null);
    setFailure(null);
    setReloaded(
      sameDocument && isSameSession(activity.stamp) ? activity.stamp : null,
    );
  }, [activity, fence.identity, fence.version]);

  // A different document is a different subject: no carried-over notice.
  useEffect(() => {
    setReloaded(null);
  }, [fence.identity]);

  const run = () => {
    const stamped = sessionStamp();
    const started = { ...fenceRef.current };
    const startedKey = `${started.identity}|${started.version}`;
    setPendingFence(startedKey);
    // A re-preview never leaves the previous SUCCESS (or guidance) on screen:
    // if this attempt fails, nothing earlier may look current.
    setShown(null);
    setFailure(null);
    setReloaded(null);
    setActivity({ ...started, stamp: stamped });
    const stillOwned = () =>
      fenceRef.current.identity === started.identity &&
      fenceRef.current.version === started.version &&
      isSameSession(stamped);
    void previewTaxEntries(type, objectId)
      .then((data) => {
        if (!stillOwned()) return;
        // The answer must describe THIS request (L4): a mismatched object is
        // never displayed as if it were this document's.
        if (data.object.type !== type || data.object.id !== objectId) {
          setFailure({
            fence: startedKey,
            error: new Error(
              'The projection answered for another document — request it again.',
            ),
          });
          return;
        }
        setShown({
          identity: started.identity,
          version: started.version,
          stamp: stamped,
          data,
        });
      })
      .catch((e: unknown) => {
        // A discarded answer is already explained by the activity effect (a
        // same-document re-read shows the notice; a new document resets it).
        if (!stillOwned()) return;
        setFailure({
          fence: startedKey,
          error: e instanceof Error ? e : new Error(String(e)),
        });
        // A typed stale refusal means the DOCUMENT moved: reload it, so the
        // panel can switch to the posted entry (or the new facts) instead of
        // offering a preview of stale data.
        const problem = e instanceof HttpError ? e.problem : null;
        if (
          problem !== null &&
          problem.code !== null &&
          STALE_CODES.has(problem.code)
        ) {
          setReloaded(stamped);
          onStale?.();
        }
      })
      .finally(() => {
        setPendingFence((p) => (p === startedKey ? null : p));
      });
  };

  return (
    <div className="space-y-2 px-3.5 py-3">
      <p className="text-[12px] text-ink-2">
        Projects the SAVED facts of this{' '}
        {type === 'expense' ? 'expense' : 'invoice'}. Save any open edits first
        — an unsaved form is not projected.
      </p>
      <Button
        variant="secondary"
        className="w-full"
        busy={pending}
        disabled={busy}
        onClick={run}
      >
        {current === null ? 'Preview entries' : 'Preview entries again'}
      </Button>
      {busy && current !== null && (
        <p aria-busy="true" className="text-[11.5px] text-ink-2">
          A document operation is in progress — this projection is from the last
          saved facts.
        </p>
      )}

      {reloaded !== null && isSameSession(reloaded) && current === null && (
        <p role="status" className="text-[11.5px] text-ink-2">
          Saved facts changed or were reloaded — preview the entries again.
        </p>
      )}

      {currentFailure !== null && (
        <ProjectionFailure
          type={type}
          failure={currentFailure}
          counterpartyId={counterpartyId}
          onEditFacts={onEditFacts}
          factsActionLabel={factsActionLabel}
          onOpenTaxFacts={onOpenTaxFacts}
        />
      )}

      {current !== null && (
        <div
          className={busy ? 'opacity-60' : undefined}
          aria-busy={busy || undefined}
        >
          <ProjectionView
            key={`${current.identity}|${current.version}`}
            projection={current.data}
          />
        </div>
      )}
    </div>
  );
}

function ProjectionView({ projection }: { projection: TaxPreviewProjection }) {
  // The base amounts are measured in the basis the SERVER captured for this
  // projection: its resolved base currency, the captured measurement basis,
  // else unknown. Never defaulted to EUR in the browser.
  const baseCurrency =
    projection.base_currency ??
    projection.measured_basis?.base_currency ??
    null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Chip tone="muted">projected</Chip>
        <Chip tone="accent">not a voucher</Chip>
      </div>
      <p className="text-[11.5px] leading-relaxed text-ink-2">
        {projection.notice || ENTRIES_NOTICE}
      </p>
      {projection.bank_settlement !== null && (
        <p className="text-[11.5px] text-ink-2">
          {`Valued at bank line #${projection.bank_settlement.bank_transaction_id} — not reserved.`}
          {projection.bank_settlement.statement_id !== null ? (
            <>
              {' '}
              <Link
                to={`/bank/statements/${projection.bank_settlement.statement_id}/tx/${projection.bank_settlement.bank_transaction_id}`}
                className="font-semibold text-accent"
              >
                Open the bank line
              </Link>
            </>
          ) : (
            ' The originating statement is not recorded.'
          )}
        </p>
      )}
      <EntryLines
        lines={projection.lines.map((line, index) => ({
          key: `line:${index}:${line.account_code}:${line.amount}:${line.is_debit}`,
          accountCode: line.account_code,
          accountName: null,
          amount: line.amount,
          currency: line.currency,
          baseAmount: line.base_amount,
          baseCurrency,
          fxRate: line.fx_rate,
          fxRateDate: line.fx_rate_date ?? null,
          fxRateSource: line.fx_rate_source ?? null,
          vatCode: line.vat_code ?? null,
          isDebit: line.is_debit,
        }))}
      />
      {projection.input_vat_entitlement != null && (
        <p className="text-[11.5px] text-ink-2">
          {`Deduction recorded by the projection: ${projection.input_vat_entitlement.basis} (${projection.input_vat_entitlement.numerator}/${projection.input_vat_entitlement.denominator})`}
        </p>
      )}
      {projection.vat_decision?.ruleId != null && (
        <p className="text-[11.5px] text-ink-2">
          {`Tax rule: ${String(projection.vat_decision.ruleId)}${
            projection.vat_decision.jurisdiction != null
              ? ` · ${String(projection.vat_decision.jurisdiction)}`
              : ''
          }`}
        </p>
      )}
      {projection.assumptions.length > 0 && (
        <p className="text-[11.5px] text-warn">
          {projection.assumptions
            .map((a) =>
              a === 'no_counterparty_treated_as_domestic'
                ? 'No counterparty is recorded — the projection treats the supply as domestic.'
                : a,
            )
            .join(' · ')}
        </p>
      )}
      <p className="text-[10.5px] text-ink-2">
        Lines are the server’s projection of the saved facts; account and VAT
        labels come from the read-only directories.
      </p>
    </div>
  );
}

/**
 * A typed server refusal: the server's message leads, its code is secondary,
 * the missing facts choose the EXISTING place that records them, and the API
 * guidance sits under a disclosure.
 */
function ProjectionFailure({
  type,
  failure,
  counterpartyId,
  onEditFacts,
  factsActionLabel,
  onOpenTaxFacts,
}: {
  /** Which document's facts the refusal is about (routes the remedy). */
  type: TaxPreviewObjectType;
  failure: Error;
  counterpartyId: number | null;
  onEditFacts?: () => void;
  factsActionLabel: string;
  onOpenTaxFacts?: () => void;
}) {
  const problem = failure instanceof HttpError ? failure.problem : null;
  if (problem === null) {
    return (
      <div role="alert" className="rounded-lg bg-err-bg px-3 py-2.5">
        <p className="text-[12.5px] font-semibold text-err">
          {humanMessage(failure.message)}
        </p>
        <p className="mt-0.5 text-[11.5px] text-ink-2">
          Nothing was posted. Try again when the service is available.
        </p>
      </div>
    );
  }

  const moved = problem.code === 'tax_preview_facts_moved';
  const unsupported = problem.code === 'tax_preview_status_unsupported';
  const facts = problem.missingFacts;
  // The SERVER names the fact's owner by prefix; route by that, never by a
  // free-text country/supplier word.
  //
  // The expense's eu_vat_facts are edited in the TAX-FACTS sheet; every other
  // expense document fact (place of supply/country, amounts, …) is edited in
  // Edit draft — including `expense.eu_vat_facts.supplierEstablishmentCountry`,
  // whose prefix is `expense.eu_vat_facts`, not a counterparty fact.
  const target = TAX_FACT_TARGETS[type];
  const taxFactName = (fact: string): string | null =>
    /^expense\.eu_vat_facts\.([A-Za-z][A-Za-z0-9]*)(?:$| \()/.exec(fact)?.[1] ??
    null;
  const needsTaxFacts = facts.some((f) => {
    const name = taxFactName(f);
    return name !== null && target.taxFacts.has(name);
  });
  // `expense.eu_vat_facts.servicePlaceRule` is NOT a eu_vat_facts member: the
  // rule is edited in the draft-editing form. So is every other document fact
  // (place of supply/country, amounts, …).
  const needsDraftFacts = facts.some(
    (f) =>
      (f.startsWith('expense.') && !f.startsWith('expense.eu_vat_facts')) ||
      taxFactName(f) === 'servicePlaceRule' ||
      taxFactName(f) === 'supplyDate' ||
      f === 'expense.eu_vat_facts.document tax marking' ||
      f.startsWith('sales_invoice.') ||
      f.startsWith('service_place_rule=') ||
      f.startsWith('place_of_supply_country') ||
      f.startsWith('vat_amount='),
  );
  const needsEntity = facts.some(
    (f) =>
      f.startsWith('entity.') ||
      f.startsWith('supplier.') ||
      f.startsWith('customer.'),
  );
  const needsOrganization = facts.some((f) => f.startsWith('organization.'));

  return (
    <div role="alert" className="space-y-1.5 rounded-lg bg-warn-bg px-3 py-2.5">
      <p className="text-[12.5px] font-semibold text-warn">
        {moved
          ? 'The saved facts changed while projecting'
          : unsupported
            ? 'This document can no longer be projected'
            : humanMessage(failure.message)}
      </p>
      {problem.code !== null && (
        <p className="text-[10.5px] uppercase tracking-wide text-ink-2">
          {problem.code}
        </p>
      )}
      {facts.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] text-ink-2">
          {facts.map((fact) => (
            <li key={fact} className="[overflow-wrap:anywhere]">
              {fact}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2 pt-0.5">
        {needsTaxFacts && onOpenTaxFacts !== undefined && (
          <Button
            variant="secondary"
            className="min-h-11 px-3 py-1.5 text-[12px]"
            onClick={onOpenTaxFacts}
          >
            Open tax facts
          </Button>
        )}
        {needsDraftFacts && onEditFacts !== undefined && (
          <Button
            variant="secondary"
            className="min-h-11 px-3 py-1.5 text-[12px]"
            onClick={onEditFacts}
          >
            {factsActionLabel}
          </Button>
        )}
        {needsEntity && (
          <Link
            to={
              counterpartyId !== null
                ? `/settings/entities/${counterpartyId}`
                : '/settings/entities'
            }
            className="inline-flex min-h-11 items-center text-[12px] font-semibold text-accent"
          >
            {counterpartyId !== null
              ? 'Open this counterparty'
              : 'Open counterparties'}
          </Link>
        )}
        {needsOrganization && (
          <Link
            to="/settings/organization"
            className="inline-flex min-h-11 items-center text-[12px] font-semibold text-accent"
          >
            Open organization
          </Link>
        )}
        {problem.retryable === true && (
          <span className="self-center text-[11.5px] text-ink-2">
            Trying again is possible — nothing was posted.
          </span>
        )}
      </div>
      {problem.howToResolve !== null && (
        <details className="text-[11px] text-ink-2">
          <summary className="cursor-pointer select-none">
            What the server suggests
          </summary>
          <p className="mt-1 [overflow-wrap:anywhere]">
            {problem.howToResolve}
          </p>
        </details>
      )}
    </div>
  );
}

// ── Shared line table (projection and posted read use the same rendering) ──

interface EntryLineView {
  key: string;
  /** Null when the posted line's account row could not be resolved (M6). */
  accountCode: string | null;
  accountId?: number;
  accountName: string | null;
  amount: number;
  currency: string;
  baseAmount: number;
  baseCurrency: string | null;
  fxRate: number;
  fxRateDate: string | null;
  fxRateSource: string | null;
  vatCode: string | null;
  isDebit: boolean;
}

interface Totals {
  currency: string | null;
  debit: number;
  credit: number;
  baseDebit: number;
  baseCredit: number;
  /** False when ANY of the four sums left the exact-integer range. */
  exact: boolean;
}

const stillExact = (t: Totals): Totals => ({
  ...t,
  exact:
    t.exact &&
    Number.isSafeInteger(t.debit) &&
    Number.isSafeInteger(t.credit) &&
    Number.isSafeInteger(t.baseDebit) &&
    Number.isSafeInteger(t.baseCredit),
});

/**
 * Debit/credit totals as the SERVER sent them, summed per currency only (no
 * conversion, no cross-currency addition).
 */
function totalsOf(lines: EntryLineView[]): Totals[] {
  const by = new Map<string, Totals>();
  for (const line of lines) {
    const key = line.currency;
    const row =
      by.get(key) ??
      ({
        currency: line.currency,
        debit: 0,
        credit: 0,
        baseDebit: 0,
        baseCredit: 0,
        exact: true,
      } satisfies Totals);
    if (line.isDebit) {
      row.debit += line.amount;
      row.baseDebit += line.baseAmount;
    } else {
      row.credit += line.amount;
      row.baseCredit += line.baseAmount;
    }
    // Exact integer arithmetic only: a sum outside the safe range is never
    // shown as if it were the total (same rule as the register's totals).
    by.set(key, stillExact(row));
  }
  return [...by.values()];
}

/** True when every line carries the same rate provenance (L2). */
function commonRate(lines: EntryLineView[]) {
  const first = lines[0];
  if (first === undefined) return null;
  const same = lines.every(
    (l) =>
      l.fxRate === first.fxRate &&
      l.fxRateDate === first.fxRateDate &&
      l.fxRateSource === first.fxRateSource,
  );
  return same
    ? { rate: first.fxRate, date: first.fxRateDate, source: first.fxRateSource }
    : null;
}

function EntryLines({ lines }: { lines: EntryLineView[] }) {
  const accountsQ = useAccounts();
  // Descriptive labels are the CURRENT directory's (L3): a historical entry's
  // codes and rates stay as the server returned them; only the human label is
  // read from the live directory.
  const codesQ = useVatCodes(todayIso());
  const accountsByCode = useMemo(
    () => new Map((accountsQ.data ?? []).map((a) => [a.code, a])),
    [accountsQ.data],
  );
  const vatLabel = useMemo(() => {
    const map = new Map(
      (codesQ.data?.codes ?? []).map((c) => [c.code, c.label]),
    );
    return (code: string | null) =>
      code === null ? null : (map.get(code) ?? code);
  }, [codesQ.data]);
  const totals = totalsOf(lines);
  const rate = commonRate(lines);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap justify-between gap-2 text-[10.5px] uppercase tracking-wide text-ink-2">
        <span>Account</span>
        <span>Debit / credit · document · base</span>
      </div>
      {rate !== null && (
        <p className="text-[10.5px] text-ink-2">
          {`All lines at rate ${rate.rate} · ${rate.date ?? 'date not recorded'} · ${rate.source ?? 'source not recorded'}`}
        </p>
      )}
      <ul className="space-y-1.5">
        {lines.map((line) => {
          const name =
            line.accountName ??
            (line.accountCode !== null
              ? (accountsByCode.get(line.accountCode)?.name ?? null)
              : null);
          return (
            <li
              key={line.key}
              className="rounded-md border border-line px-2.5 py-2 text-[12px]"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {line.accountCode !== null ? (
                    <Link
                      to={`/settings/accounts/${encodeURIComponent(line.accountCode)}`}
                      className="font-mono text-[11.5px] font-semibold text-accent"
                    >
                      {line.accountCode}
                    </Link>
                  ) : (
                    <span className="text-[11.5px] font-semibold text-ink-2">
                      {accountsQ.isPending
                        ? 'Account name is loading'
                        : `Account id ${line.accountId ?? '?'} — name not loaded`}
                    </span>
                  )}
                  {name !== null && (
                    <span className="ml-1.5 text-ink-2">{name}</span>
                  )}
                </span>
                <span className="whitespace-nowrap tabular-nums">
                  {line.isDebit ? 'Dr' : 'Cr'}{' '}
                  {MONEY(line.amount, line.currency)}
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-[11px] text-ink-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {line.vatCode !== null ? (
                    <Link to="/settings/vat-codes" className="text-accent">
                      {line.vatCode}
                      {vatLabel(line.vatCode) !== line.vatCode
                        ? ` · ${vatLabel(line.vatCode)}`
                        : ''}
                    </Link>
                  ) : (
                    'No VAT code'
                  )}
                </span>
                <span className="whitespace-nowrap tabular-nums">
                  {`base ${MONEY(line.baseAmount, line.baseCurrency)}`}
                </span>
              </div>
              {rate === null && (
                <div className="mt-0.5 text-[10.5px] text-ink-2">
                  {`rate ${line.fxRate} · ${line.fxRateDate ?? 'date not recorded'} · ${line.fxRateSource ?? 'source not recorded'}`}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {totals.length > 0 && (
        <div className="space-y-0.5 border-t border-line pt-1 text-[11px] text-ink-2">
          {totals.map((t) =>
            t.exact ? (
              <p key={t.currency ?? 'none'} className="tabular-nums">
                {`Σ Dr ${MONEY(t.debit, t.currency)} / base ${MONEY(t.baseDebit, lines[0]?.baseCurrency ?? null)}`}
                {' · '}
                {`Σ Cr ${MONEY(t.credit, t.currency)} / base ${MONEY(t.baseCredit, lines[0]?.baseCurrency ?? null)}`}
              </p>
            ) : (
              <p key={t.currency ?? 'none'}>
                {`Totals unavailable for ${t.currency ?? 'this currency'} — the exact sum exceeds the integer range, so no total is shown.`}
              </p>
            ),
          )}
        </div>
      )}
      {accountsQ.isError && (
        <p className="text-[11px] text-ink-2">
          Account names could not be loaded — raw account details are shown.
        </p>
      )}
      {codesQ.isError && (
        <p className="text-[11px] text-ink-2">
          VAT labels could not be loaded — the stored codes are shown.
        </p>
      )}
    </div>
  );
}

// ── Posted/reversed: immutable ledger read ─────────────────────────────────

function PostedEntryPanel({
  voucherId,
  status,
}: {
  voucherId: number;
  status: string;
}) {
  const entryQ = useQuery({
    queryKey: postedEntryKeys.one(voucherId),
    queryFn: () => getPostedEntry(voucherId),
  });
  const accountsQ = useAccounts();
  const orgQ = useOrganization();

  const accountsById = useMemo(
    () => new Map((accountsQ.data ?? []).map((a) => [a.id, a])),
    [accountsQ.data],
  );
  // The base amounts are the organisation's base currency (the ledger's unit).
  // Prefer the server-resolved EFFECTIVE currency; the stored override may be
  // null while the active plugin supplies the real one.
  const baseCurrency =
    orgQ.data?.effective_base_currency ?? orgQ.data?.base_currency ?? null;

  if (entryQ.isPending || accountsQ.isPending)
    return <SkeletonRows count={3} />;
  if (entryQ.isError) {
    return (
      <LoadError
        message={
          entryQ.error instanceof Error
            ? entryQ.error.message
            : 'Failed to load the posted entry'
        }
        onRetry={() => void entryQ.refetch()}
      />
    );
  }
  const entry = entryQ.data;
  const reversed = status === 'reversed';
  return (
    <div className="space-y-2 px-3.5 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[13px] font-semibold">{entry.voucher_number}</p>
        <span className="text-[11.5px] text-ink-2">
          {`tax point ${entry.tax_point_date}`}
        </span>
      </div>
      <p className="text-[11.5px] text-ink-2">
        Posted entry — immutable history. These are the lines that were booked;
        nothing here is recalculated with today’s rules.
      </p>
      {(entry.reverses_id !== null || entry.corrects_object_type !== null) && (
        <p className="text-[11.5px] text-ink-2">
          {entry.reverses_id !== null
            ? `A reversal of entry #${entry.reverses_id}.`
            : `A correction of ${entry.corrects_object_type ?? 'an entry'}${
                entry.corrects_object_id !== null
                  ? ` #${entry.corrects_object_id}`
                  : ''
              }.`}
          {entry.reason !== null ? ` Reason: ${entry.reason}` : ''}
        </p>
      )}
      {reversed && (
        <p className="text-[11.5px] text-ink-2">
          {entry.corrects_object_type !== null
            ? 'This document was corrected. The entry shown is the current corrected entry; earlier entries are not available in this view.'
            : 'This document was corrected. Its linked entry is shown as recorded.'}
        </p>
      )}
      <EntryLines
        lines={entry.lines.map((line) => {
          const account = accountsById.get(line.account_id);
          return {
            key: `line:${line.id}`,
            accountCode: account?.code ?? null,
            accountId: line.account_id,
            accountName: account?.name ?? null,
            amount: line.amount,
            currency: line.currency,
            baseAmount: line.base_amount,
            baseCurrency,
            fxRate: line.fx_rate,
            fxRateDate: line.fx_rate_date,
            fxRateSource: line.fx_rate_source,
            vatCode: line.vat_code,
            isDebit: line.is_debit,
          };
        })}
      />
      {entry.input_vat_entitlement_basis !== null && (
        <p className="text-[11.5px] text-ink-2">
          {`Input-VAT deduction recorded at posting: ${entry.input_vat_entitlement_basis}`}
          {entry.input_vat_deduction_numerator !== null &&
          entry.input_vat_deduction_denominator !== null
            ? ` (${entry.input_vat_deduction_numerator}/${entry.input_vat_deduction_denominator})`
            : ''}
        </p>
      )}
      <p className="text-[10.5px] text-ink-2">
        Amounts as posted. Account and VAT labels are read from the current
        directories; a code no longer listed stays visible as its raw value.
      </p>
    </div>
  );
}

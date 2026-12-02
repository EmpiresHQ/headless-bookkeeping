import { type Expense, type PeriodWarning, type ReportingPeriod } from '../api';
import { formatTotals, totalsByCurrency } from '../books/listOrder';
import { useSheet } from '../lib/useSheet';
import { entityName, shortDate } from '../queries/books';
import {
  expensesMissingInvoiceNumbers,
  periodExpenses,
  periodInvoices,
  usePeriodWarnings,
} from '../queries/reports';
import { useEntities, useExpenses, useInvoices } from '../queries/shared';
import { AmountText } from '../ui/AmountText';
import { GroupHeader } from '../ui/GroupHeader';
import { GroupLabel, ListGroup, ListRow } from '../ui/List';
import { CheckNotice, checkState } from './checkStatus';
import { FixInvoiceNumberSheet } from './FixInvoiceNumberSheet';
import {
  BUCKET_ORDER,
  bucketWarnings,
  PERIOD_BUCKETS,
  periodItemsHref,
} from './periodItems';

type PeriodProp = Pick<
  ReportingPeriod,
  'id' | 'start_date' | 'end_date' | 'status' | 'filed_at'
>;

/** Missing supplier document numbers, independent of tax-report eligibility.
 * The fix remains available only while the period is open. */
export function InvoiceNumbersSection({ period }: { period: PeriodProp }) {
  const expensesQ = useExpenses();
  const entitiesQ = useEntities();
  const fix = useSheet<Expense>();

  const entities = entitiesQ.data ?? [];
  // A failed/pending expenses read is NOT "no gaps" (issue #255): gaps are
  // derived only from a list that actually loaded; the status is explicit.
  const gaps =
    expensesQ.data !== undefined
      ? expensesMissingInvoiceNumbers(expensesQ.data, period)
      : [];
  const state = checkState([expensesQ]);
  const locked = period.status === 'locked';

  // Note: an early `if (gaps.length === 0) return null` here would unmount
  // the sheet mount below along with the gap group the moment the LAST gap
  // is fixed (the fix's own `invalidateReports` refetch drops `gaps` to
  // zero while the sheet is still closing) — killing its exit animation
  // mid-flight. Gate the gap-list markup on `gaps.length > 0` instead and
  // keep the sheet mount reachable regardless.
  return (
    <>
      <CheckNotice what="supplier invoice numbers" queries={[expensesQ]} />
      {gaps.length === 0 && expensesQ.data !== undefined && (
        <p className="mx-6 mb-3.5 text-[12.5px] text-ink-2">
          {state === 'checked'
            ? 'No supplier invoice numbers missing from the recorded purchases in this period.'
            : 'No missing supplier invoice numbers in the last loaded result; not confirmed current.'}
        </p>
      )}
      {gaps.length > 0 && (
        <>
          <GroupLabel>Supplier invoice numbers to add</GroupLabel>
          <ListGroup>
            {gaps.map((e) => {
              const supplier = entityName(entities, e.supplier_id);
              const subtitle = `${e.category} · ${shortDate(e.tax_point_date)} · no invoice number`;
              const trailing = (
                <AmountText
                  cents={-(e.effective_gross_amount ?? e.gross_amount)}
                  currency={e.currency}
                  className="block text-[14px]"
                />
              );
              return locked ? (
                <ListRow
                  key={e.id}
                  title={supplier ?? e.category}
                  subtitle={subtitle}
                  trailing={trailing}
                />
              ) : (
                <ListRow
                  key={e.id}
                  onClick={() => fix.open(e)}
                  title={supplier ?? e.category}
                  subtitle={subtitle}
                  trailing={trailing}
                />
              );
            })}
          </ListGroup>
          <p className="mx-6 -mt-2 mb-3.5 text-[12px] text-ink-2">
            {locked
              ? 'The period is locked — numbers can no longer be edited here.'
              : 'Check the source documents and add invoice numbers where present. This list checks document completeness; the generated declaration determines which purchases are reportable.'}
          </p>
        </>
      )}
      {fix.payload !== null && (
        <FixInvoiceNumberSheet
          key={`${fix.payload.id}-${fix.epoch}`}
          expense={fix.payload}
          supplierName={entityName(entities, fix.payload.supplier_id)}
          open={fix.isOpen}
          onOpenChange={(o) => !o && fix.close()}
        />
      )}
    </>
  );
}

/** Aggregate straggler rows: one per non-empty bucket, each opening that
 *  bucket's OWN objects for this period (issue #261) — never a global list. */
function stragglerRows(periodId: number, warnings: PeriodWarning[]) {
  return BUCKET_ORDER.map((key) => ({
    ...PERIOD_BUCKETS[key],
    to: periodItemsHref(periodId, key),
    count: bucketWarnings(warnings, key).length,
  })).filter((b) => b.count > 0);
}

/**
 * ADR-0015's "stranded items stay visible": the advisory pre-lock warnings
 * as navigations into this period's own work lists. Open periods only (the
 * endpoint is a pre-close aid); the server NEVER blocks on these. The raw `description`
 * (embeds cents, Reality #8) is never rendered.
 */
export function StragglersSection({ period }: { period: PeriodProp }) {
  const warningsQ = usePeriodWarnings(period.id, period.status === 'open');
  if (period.status !== 'open') return null;
  const rows =
    warningsQ.data !== undefined
      ? stragglerRows(period.id, warningsQ.data)
      : [];
  const state = checkState([warningsQ]);

  // Checking / unavailable / stale are stated, never collapsed into "none"
  // (issue #255); rows cached from an earlier load stay visible.
  return (
    <>
      <GroupLabel>Not decided in this period</GroupLabel>
      <CheckNotice what="undecided items" queries={[warningsQ]} />
      {rows.length > 0 && (
        <ListGroup>
          {rows.map((r) => (
            <ListRow
              key={r.key}
              to={r.to}
              title={r.label(r.count)}
              subtitle={r.subtitle}
            />
          ))}
        </ListGroup>
      )}
      {rows.length === 0 && warningsQ.data !== undefined && (
        <p className="mx-6 mb-3.5 text-[12.5px] text-ink-2">
          {state === 'checked'
            ? 'None — no pending approvals or unposted drafts dated in this period.'
            : 'None in the last loaded result — not confirmed current.'}
        </p>
      )}
    </>
  );
}

/**
 * The honest §7 drill-down substitute (Reality #10): every LIVE document
 * DATED in the period, as real Books navigations — declaration → documents
 * → object detail in two taps. Labeled by date membership, never as per-box
 * composition (the box routing is country-plugin logic).
 */
export function InPeriodSection({ period }: { period: PeriodProp }) {
  const expensesQ = useExpenses();
  const invoicesQ = useInvoices();
  const entitiesQ = useEntities();
  const entities = entitiesQ.data ?? [];

  // BOTH sources or no rows: rendering after only one list resolves showed a
  // half-total for a moment (P05 final-review transient). Loading/failure is
  // stated for the section as a whole (issue #255), never an empty section.
  const notice = (
    <CheckNotice
      what="documents dated in this period"
      queries={[expensesQ, invoicesQ]}
    />
  );
  if (expensesQ.data === undefined || invoicesQ.data === undefined) {
    return (
      <>
        <GroupLabel>Documents in this period</GroupLabel>
        {notice}
      </>
    );
  }

  const purchases = periodExpenses(expensesQ.data, period);
  const sales = periodInvoices(invoicesQ.data, period);
  if (purchases.length === 0 && sales.length === 0) {
    return (
      <>
        <GroupLabel>Documents in this period</GroupLabel>
        {notice}
        <p className="mx-6 mb-3.5 text-[12.5px] text-ink-2">
          {checkState([expensesQ, invoicesQ]) === 'checked'
            ? 'No documents dated in this period.'
            : 'No documents dated in this period in the last loaded result — not confirmed current.'}
        </p>
      </>
    );
  }

  const purchasesTotal = totalsByCurrency(
    purchases,
    (e) => -(e.effective_gross_amount ?? e.gross_amount),
    (e) => e.currency,
  );
  const salesTotal = totalsByCurrency(
    sales,
    (i) => i.gross_amount,
    (i) => i.currency,
  );

  return (
    <>
      {notice}
      {sales.length > 0 && (
        <ListGroup
          label={
            <GroupHeader
              wrap
              label="Sales in this period"
              trailing={`${formatTotals(salesTotal)} · ${sales.length}`}
            />
          }
        >
          {sales.map((i) => (
            <ListRow
              key={i.id}
              to={`/books/invoices/${i.id}`}
              title={entityName(entities, i.customer_id) ?? i.invoice_number}
              subtitle={`${i.invoice_number} · ${shortDate(i.tax_point_date)}`}
              trailing={
                <AmountText
                  cents={i.gross_amount}
                  currency={i.currency}
                  showSign
                  className="block text-[14px]"
                />
              }
            />
          ))}
        </ListGroup>
      )}
      {purchases.length > 0 && (
        <ListGroup
          label={
            <GroupHeader
              wrap
              label="Purchases in this period"
              trailing={`${formatTotals(purchasesTotal)} · ${purchases.length}`}
            />
          }
        >
          {purchases.map((e) => (
            <ListRow
              key={e.id}
              to={`/books/expenses/${e.id}`}
              title={entityName(entities, e.supplier_id) ?? e.category}
              subtitle={`${e.category} · ${shortDate(e.tax_point_date)}`}
              trailing={
                <AmountText
                  cents={-(e.effective_gross_amount ?? e.gross_amount)}
                  currency={e.currency}
                  className="block text-[14px]"
                />
              }
            />
          ))}
        </ListGroup>
      )}
      <p className="mx-6 -mt-2 mb-3.5 text-[12px] text-ink-2">
        Documents dated in this period. Late corrections against a closed period
        are re-dated into the next open period and appear there instead.
      </p>
    </>
  );
}

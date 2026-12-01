import type { ReactNode } from 'react';
import { useSheet } from '../lib/useSheet';
import { UploadDocumentSheet } from '../upload/UploadDocumentSheet';
import { OverviewWorkStatus } from './OverviewWorkStatus';
import { Link } from 'react-router-dom';
import type { Expense, SalesInvoice } from '../api';
import { statusChip } from '../books/chips';
import { useNeedsTriage, usePendingApprovals } from '../queries/inbox';
import { shortDate } from '../queries/books';
import { useEntities, useExpenses, useInvoices } from '../queries/shared';
import { useOrganization } from '../queries/settings';
import { AmountText } from '../ui/AmountText';
import { Button } from '../ui/Button';
import { LinkButton } from '../ui/LinkButton';

/**
 * /overview — the accountant's landing workspace (rollout packet 02).
 *
 * Every block is real query data on the EXISTING cache keys, so the Inbox,
 * Books and Settings invalidations already refresh the counts here. No new
 * accounting is computed in the browser: the screen counts rows and links
 * out to the queues and detail routes that own the work. A failed read is
 * stated as failed (never shown as zero/all-clear), and one failing block
 * never hides a block whose own read succeeded.
 */

/** The minimum a block row needs from a query to be honest about its state. */
interface ReadState {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => unknown;
}

const CARD = 'rounded-lg border border-line bg-surface';
const ROW =
  'flex min-h-11 items-center gap-3 border-b border-line px-4 py-3 last:border-b-0';
const LINK_ROW = `${ROW} hover:bg-fill`;
const QUIET_LINK =
  'inline-flex min-h-11 items-center text-[13px] font-semibold text-accent';

/** One recent source object, either kind, with the route that owns it. */
export interface RecentDocument {
  /** Stable, kind-scoped key: expense 12 and invoice 12 are different rows. */
  key: string;
  kind: 'expense' | 'invoice';
  id: number;
  to: string;
  date: string;
  counterpartyId: number | null;
  amountCents: number;
  currency: string;
  status: string;
}

/**
 * Latest source objects of both kinds merged by business date (tax point)
 * and cut to `limit`. Cancelled expenses are not documents to work on, and
 * a credited expense shows its effective amount (the live figure). The
 * comparator is total — date, then id, then kind — so equal dates and equal
 * ids still order deterministically. Inputs are never sorted or mutated:
 * the merged array is a new one.
 */
export function recentDocuments(
  expenses: Expense[],
  invoices: SalesInvoice[],
  limit = 5,
): RecentDocument[] {
  const rows: RecentDocument[] = [
    ...expenses
      .filter((e) => !e.cancelled)
      .map((e) => ({
        key: `expense-${e.id}`,
        kind: 'expense' as const,
        id: e.id,
        to: `/books/expenses/${e.id}`,
        date: e.tax_point_date,
        counterpartyId: e.supplier_id,
        amountCents: e.effective_gross_amount ?? e.gross_amount,
        currency: e.currency,
        status: e.status,
      })),
    ...invoices.map((i) => ({
      key: `invoice-${i.id}`,
      kind: 'invoice' as const,
      id: i.id,
      to: `/books/invoices/${i.id}`,
      date: i.tax_point_date,
      counterpartyId: i.customer_id,
      amountCents: i.gross_amount,
      currency: i.currency,
      status: i.status,
    })),
  ];
  return rows
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        b.id - a.id ||
        a.kind.localeCompare(b.kind),
    )
    .slice(0, limit);
}

/** Drafts are business objects awaiting posting, not vouchers (ADR-0045).
 *  Cancelled expenses are not drafts — the Books draft filter omits them. */
export const draftCount = (
  rows: { status: string; cancelled?: boolean }[],
): number => rows.filter((r) => !r.cancelled && r.status === 'draft').length;

function counterpartyName(
  doc: RecentDocument,
  entities: { id: number; name: string }[],
): string {
  const isExpense = doc.kind === 'expense';
  if (doc.counterpartyId == null) {
    return isExpense ? 'No supplier' : 'No customer';
  }
  const found = entities.find((e) => e.id === doc.counterpartyId);
  if (found) return found.name;
  // Assigned, but its name is not loaded — never claimed as "No supplier".
  return isExpense
    ? `Supplier #${doc.counterpartyId}`
    : `Customer #${doc.counterpartyId}`;
}

function CardHead({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-1.5">
      <h2 className="text-[13px] font-semibold">{title}</h2>
      {hint != null && <span className="text-[11px] text-ink-2">{hint}</span>}
      {action}
    </div>
  );
}

function LoadingRow({ label }: { label: string }) {
  return (
    <div aria-busy="true" className={ROW}>
      <span className="h-3 w-1/2 animate-pulse rounded bg-line" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

function LoadingBlock({ label }: { label: string }) {
  return (
    <div aria-busy="true">
      <LoadingRow label={label} />
      <LoadingRow label={label} />
    </div>
  );
}

function FailureRow({ label, query }: { label: string; query: ReadState }) {
  return (
    <div role="alert" className={`${ROW} flex-wrap`}>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold text-err">{label}</p>
        {query.error instanceof Error && (
          <p className="mt-0.5 text-[11.5px] text-ink-2 [overflow-wrap:anywhere]">
            {query.error.message}
          </p>
        )}
      </div>
      <Button
        variant="secondary"
        aria-label={`Retry: ${label}`}
        onClick={() => void query.refetch()}
      >
        Retry
      </Button>
    </div>
  );
}

/** A work-queue row: a link when there is work, a plain statement when the
 *  count is honestly zero (a link to a known-empty queue would imply work). */
function QueueRow({
  to,
  title,
  hint,
  count,
  query,
}: {
  to: string;
  title: string;
  hint: string;
  count: number;
  query: ReadState;
}) {
  if (query.isPending) return <LoadingRow label={`Checking ${title}…`} />;
  if (query.isError) {
    return <FailureRow label={`${title} could not be loaded.`} query={query} />;
  }
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-medium">{title}</span>
        <span className="mt-0.5 block text-[11.5px] text-ink-2">{hint}</span>
      </span>
      <span className="text-[11.5px] font-semibold tabular-nums text-ink-2">
        {count === 0 ? 'None' : count}
      </span>
      {count > 0 && (
        <span aria-hidden className="flex-none text-base text-chevron">
          ›
        </span>
      )}
    </>
  );
  if (count === 0) return <div className={ROW}>{body}</div>;
  return (
    <Link to={to} className={LINK_ROW}>
      {body}
    </Link>
  );
}

export function OverviewScreen() {
  const uploadSheet = useSheet();
  const triageQ = useNeedsTriage({ poll: true });
  const approvalsQ = usePendingApprovals({ poll: true });
  const expensesQ = useExpenses();
  const invoicesQ = useInvoices();
  const entitiesQ = useEntities();
  const orgQ = useOrganization();

  const draftExpenses = draftCount(expensesQ.data ?? []);
  const draftInvoices = draftCount(invoicesQ.data ?? []);
  const docs = recentDocuments(expensesQ.data ?? [], invoicesQ.data ?? []);
  // "No documents" is only said when BOTH sources answered.
  const docsReady = expensesQ.isSuccess && invoicesQ.isSuccess;
  const entities = entitiesQ.data ?? [];

  const org = orgQ.data;
  const orgLine = orgQ.isError
    ? 'Organization details unavailable'
    : orgQ.isPending
      ? 'Loading organization…'
      : [org?.name ?? 'Bookkeeping workspace', org?.base_currency]
          .filter((part): part is string => Boolean(part))
          .join(' · ');

  return (
    <div className="mx-auto max-w-6xl px-4 pb-8 sm:px-5">
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 pb-4 pt-6">
        <div className="min-w-0 max-w-full">
          <h1 className="text-[26px] font-semibold leading-tight">Overview</h1>
          <p className="mt-1 text-[12.5px] text-ink-2 [overflow-wrap:anywhere]">
            {orgLine}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 pb-0.5">
          <Link to="/inbox" className={QUIET_LINK}>
            Inbox
          </Link>
          <Button onClick={() => uploadSheet.open()}>Upload document</Button>
          <LinkButton to="/documents" variant="secondary">
            Documents
          </LinkButton>
        </div>
      </header>

      <div className="grid items-start gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-4">
          <section className={CARD}>
            <CardHead title="Intake and approvals" />
            <QueueRow
              to="/inbox?seg=triage"
              title="Documents to triage"
              hint="Intake waiting for a decision"
              count={triageQ.data?.length ?? 0}
              query={triageQ}
            />
            <QueueRow
              to="/inbox?seg=approvals"
              title="Pending approvals"
              hint="Items awaiting an approval decision"
              count={approvalsQ.data?.length ?? 0}
              query={approvalsQ}
            />
          </section>

          <section className={CARD}>
            <CardHead title="Draft documents" hint="Not posted" />
            <QueueRow
              to="/documents?type=acquisitions&status=draft"
              title="Draft expenses"
              hint="Expense details still incomplete"
              count={draftExpenses}
              query={expensesQ}
            />
            <QueueRow
              to="/documents?type=sales&status=draft"
              title="Draft sales invoices"
              hint="Invoices not yet issued"
              count={draftInvoices}
              query={invoicesQ}
            />
          </section>
        </div>

        <section className={CARD}>
          <CardHead
            title="Recent documents"
            hint="Latest five by tax point date"
            action={
              <Link to="/documents" className={QUIET_LINK}>
                All documents
              </Link>
            }
          />
          {docs.length === 0 &&
            (expensesQ.isPending || invoicesQ.isPending) && (
              <LoadingBlock label="Loading recent documents…" />
            )}
          {docs.map((doc) => (
            <Link key={doc.key} to={doc.to} className={LINK_ROW}>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-medium [overflow-wrap:anywhere]">
                  {entitiesQ.isPending && doc.counterpartyId !== null
                    ? 'Loading counterparty…'
                    : counterpartyName(doc, entities)}
                </span>
                <span className="mt-0.5 block text-[11.5px] text-ink-2">
                  {doc.kind === 'expense' ? 'Expense' : 'Invoice'} ·{' '}
                  {shortDate(doc.date)}
                </span>
              </span>
              <AmountText
                cents={doc.amountCents}
                currency={doc.currency}
                className="max-w-[42%] text-right text-[13px] [overflow-wrap:anywhere]"
              />
              <span className="flex-none">{statusChip(doc.status)}</span>
            </Link>
          ))}
          {docs.length === 0 && docsReady && (
            <div className="px-4 py-8 text-center">
              <p className="text-[13.5px] font-semibold">No documents yet</p>
              <p className="mt-1 text-[12.5px] text-ink-2">
                Expenses and sales invoices appear here.
              </p>
              <Link
                to="/documents"
                className="mt-3 inline-flex min-h-11 items-center text-[13px] font-semibold text-accent"
              >
                Open Documents
              </Link>
            </div>
          )}
          {(expensesQ.isPending || invoicesQ.isPending) && docs.length > 0 && (
            <p aria-busy="true" className="px-4 py-2 text-[11px] text-ink-2">
              Loading the remaining documents…
            </p>
          )}
          {expensesQ.isError && (
            <FailureRow
              label="Expenses could not be loaded."
              query={expensesQ}
            />
          )}
          {invoicesQ.isError && (
            <FailureRow
              label="Invoices could not be loaded."
              query={invoicesQ}
            />
          )}
          {entitiesQ.isError && (
            <FailureRow
              label="Counterparty names could not be loaded."
              query={entitiesQ}
            />
          )}
        </section>
      </div>

      <OverviewWorkStatus />
      {uploadSheet.epoch > 0 && (
        <UploadDocumentSheet
          key={`upload-${uploadSheet.epoch}`}
          open={uploadSheet.isOpen}
          onOpenChange={(open) => !open && uploadSheet.close()}
        />
      )}
      <nav aria-label="Working areas" className={`${CARD} mt-4`}>
        <CardHead title="Go to" />
        <div className="grid grid-cols-1 gap-1 p-2 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { to: '/bank', label: 'Bank' },
            { to: '/reports', label: 'Reports' },
            { to: '/settings/entities', label: 'Counterparties' },
            { to: '/documents', label: 'Documents' },
          ].map((link) => (
            <Link
              key={link.to}
              to={link.to}
              className="flex min-h-11 items-center justify-between gap-2 rounded-md px-2 text-[13px] font-medium text-accent hover:bg-fill"
            >
              {link.label}
              <span aria-hidden className="text-chevron">
                ›
              </span>
            </Link>
          ))}
        </div>
      </nav>
    </div>
  );
}

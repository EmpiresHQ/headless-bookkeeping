import { useEffect, useRef } from 'react';
import { BadgeCheck } from 'lucide-react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { LABELS, statusChip } from '../books/chips';
import { NewExpenseSheet, NewInvoiceSheet } from '../books/create';
import { DocThumbLightbox } from '../inbox/DocThumbLightbox';
import { POSITION_ROW, useReturnPosition } from '../lib/listPosition';
import { useSheet } from '../lib/useSheet';
import { useOriginState } from '../lib/returnNavigation';
import {
  shortDate,
  STATUS_FILTERS,
  useDocumentsArchive,
} from '../queries/books';
import { useEntities, useExpenses, useInvoices } from '../queries/shared';
import { LargeTitleHeader } from '../shell/Headers';
import { UploadDocumentSheet } from '../upload/UploadDocumentSheet';
import { AmountText } from '../ui/AmountText';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { EmptyState, SkeletonRows } from '../ui/Feedback';
import { LoadError } from '../ui/LoadError';
import { SearchInput } from '../ui/SearchInput';
import { SegmentedControl } from '../ui/SegmentedControl';
import {
  archiveSourceMap,
  filterRegister,
  formatNeutralTotals,
  pageWindow,
  PAGE_SIZES,
  parseRegisterQuery,
  registerRows,
  registerTotals,
  rangeProblem,
  sourceFor,
  type RegisterRow,
  type RegisterType,
  type SourceState,
} from './register';

/**
 * One kind's footer total. Three honest states:
 * - excluded by the current type filter → said as excluded (not zero/unknown);
 * - its source has not answered → "loading…" / "unavailable", never a dash
 *   that reads as a complete total (the source's LoadError carries the Retry);
 * - answered → the per-currency figure.
 */
function KindTotal({
  label,
  state,
  included,
  totals,
}: {
  label: string;
  state: string | null;
  included: boolean;
  totals: string;
}) {
  if (!included) {
    return (
      <span>
        {label}{' '}
        <b className="font-medium text-ink-2">not included by this filter</b>
      </span>
    );
  }
  if (state !== null) {
    // The source read's own LoadError already carries the Retry: the totals
    // footer states the state and adds no anonymous second recovery button.
    return (
      <span>
        {label} <b className="font-semibold text-ink-2">{state}</b>
      </span>
    );
  }
  return (
    <span>
      {label} <b className="font-semibold tabular-nums">{totals || '—'}</b>
    </span>
  );
}

/** One quiet inline link for the adjacent surfaces this register does not
 *  absorb (review queue, source archive, credit notes). */
function QuietLink({ to, children }: { to: string; children: string }) {
  return (
    <Link
      to={to}
      className="inline-flex min-h-11 items-center text-[12.5px] font-semibold text-accent"
    >
      {children}
    </Link>
  );
}

/** The archive-dependent source marker. Missing is only claimed after the
 *  archive has answered; a pending or failed read says so. */
function SourceCell({ source, label }: { source: SourceState; label: string }) {
  if (source.state === 'ready') {
    return (
      <DocThumbLightbox
        id={source.documentId}
        label={label}
        className="h-11 w-11 rounded-md border border-line"
      />
    );
  }
  if (source.state === 'unknown') {
    return source.reason === 'loading' ? (
      <span className="inline-flex min-h-11 items-center text-[11px] text-ink-2">
        Checking…
      </span>
    ) : (
      <span
        className="inline-flex min-h-11 items-center text-[11px] text-err"
        title="The document archive could not be loaded"
      >
        Unknown
      </span>
    );
  }
  return (
    <span className="inline-flex min-h-11 items-center text-[11px] text-ink-2">
      No source
    </span>
  );
}

function TypeCell({ row }: { row: RegisterRow }) {
  return row.kind === 'acquisition' ? 'Purchase' : 'Sale';
}

/** Status as the row really is: a cancelled object says Cancelled instead
 *  of the status it had before, and reconciliation is a fact about the
 *  posted money — shown on the phone layout too, not only in the desktop
 *  column. */
function RowStatus({ row }: { row: RegisterRow }) {
  return (
    <span className="flex items-center gap-1.5">
      {row.cancelled ? (
        <Chip tone="muted">Cancelled</Chip>
      ) : (
        statusChip(row.status)
      )}
      {row.reconciled && !row.cancelled && (
        <span
          role="img"
          aria-label="Reconciled with a bank transaction"
          title="Reconciled with a bank transaction"
          className="text-[13px]"
        >
          <BadgeCheck size={14} aria-hidden="true" className="text-ok" />
        </span>
      )}
    </span>
  );
}

/**
 * /documents — the unified register (rollout packet 03): acquisitions
 * (expenses) and sales (sales invoices) as one type-tabbed list, each row
 * still its own business object and detail route. Accounting stays in the
 * existing screens and sheets; this screen only lists, filters, pages and
 * links out.
 */
export function DocumentsScreen() {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const originState = useOriginState();
  const query = parseRegisterQuery(params);

  const expensesQ = useExpenses();
  const invoicesQ = useInvoices();
  const entitiesQ = useEntities();
  const docsQ = useDocumentsArchive();

  const entities = entitiesQ.data ?? [];
  const names = new Map(entities.map((e) => [e.id, e.name]));
  const nameOf = (row: RegisterRow): string => {
    const isAcquisition = row.kind === 'acquisition';
    if (row.counterpartyId === null) {
      return isAcquisition ? 'No supplier' : 'No customer';
    }
    return (
      names.get(row.counterpartyId) ??
      `${isAcquisition ? 'Supplier' : 'Customer'} #${row.counterpartyId}`
    );
  };

  const rows = registerRows(expensesQ.data ?? [], invoicesQ.data ?? []);
  const filtered = filterRegister(rows, query, nameOf);
  const totals = registerTotals(filtered);
  const pageWin = pageWindow(filtered.length, query.pageSize, query.page);
  const pageRows = filtered.slice(pageWin.start, pageWin.end);
  const incomplete = expensesQ.isError || invoicesQ.isError;
  // Per-KIND source state. A kind whose read has not answered is never shown
  // as a complete/empty total: its footer entry states the state instead.
  const kindState = (q: { isPending: boolean; isError: boolean }) =>
    q.isError ? 'unavailable' : q.isPending ? 'loading…' : null;
  const expenseState = kindState(expensesQ);
  const invoiceState = kindState(invoicesQ);
  const includesKind = (kind: 'acquisitions' | 'sales') =>
    query.type === 'all' || query.type === kind;
  // Totals cover every matching document only when every kind the current
  // filter INCLUDES has answered. An excluded kind is not "unknown" — it is
  // not part of this view at all.
  const totalsComplete =
    (query.type === 'sales' || expenseState === null) &&
    (query.type === 'acquisitions' || invoiceState === null);
  const rowsReady = totalsComplete;

  const rootRef = useRef<HTMLDivElement>(null);
  useReturnPosition(rootRef, rowsReady);

  // A search by counterparty name is only complete once the names arrived:
  // while they load, or after they failed, an empty list proves nothing.
  const searchingByName = query.q.trim() !== '';
  const searchPending = searchingByName && entitiesQ.isPending;
  const searchIncomplete = searchingByName && entitiesQ.isError;
  const searchReady = !searchPending && !searchIncomplete;
  // Do not clamp a deep page on partial data: rows need both lists, and a
  // name search additionally needs the names.
  const clampReady = rowsReady && searchReady;

  // Restriction changes return to page 1 ATOMICALLY, in the write itself —
  // never in an effect reacting to the URL: a POP back to an earlier
  // filter+page entry is the browser's answer and must be preserved.
  const setFilter = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    next.delete('page');
    setParams(next, { replace: true, state });
  };

  // Clamp an out-of-range page in the URL too (e.g. rows deleted since the
  // address was saved), so what is shown and what is linked agree.
  useEffect(() => {
    if (!clampReady || pageWin.page === query.page) return;
    const next = new URLSearchParams(params);
    if (pageWin.page === 1) next.delete('page');
    else next.set('page', String(pageWin.page));
    setParams(next, { replace: true, state });
  }, [clampReady, pageWin.page, query.page, params, setParams, state]);
  const setPage = (page: number) => {
    const next = new URLSearchParams(params);
    if (page === 1) next.delete('page');
    else next.set('page', String(page));
    setParams(next, { state });
  };

  const restrictionsPresent =
    query.counterpartyId !== null ||
    query.type !== 'all' ||
    query.q !== '' ||
    query.status !== 'all' ||
    query.from !== null ||
    query.to !== null ||
    query.includeCancelled;
  const reset = () => {
    const next = new URLSearchParams(params);
    for (const key of [
      'counterparty',
      'type',
      'q',
      'status',
      'from',
      'to',
      'cancelled',
      'page',
    ]) {
      next.delete(key);
    }
    setParams(next, { replace: true, state });
  };

  const expenseSheet = useSheet();
  const invoiceSheet = useSheet();
  const uploadSheet = useSheet();

  const archive = {
    status: docsQ.isError
      ? ('error' as const)
      : docsQ.isSuccess
        ? ('ready' as const)
        : ('pending' as const),
    byExpenseId: archiveSourceMap(docsQ.data ?? []),
  };

  return (
    <div className="mx-auto max-w-6xl px-4 pb-8 sm:px-5">
      <LargeTitleHeader title="Documents" />

      <div className="flex flex-wrap items-center gap-2 px-4 pb-2 sm:px-5">
        <Button onClick={() => uploadSheet.open()}>Upload</Button>
        <Button variant="secondary" onClick={() => expenseSheet.open()}>
          New expense
        </Button>
        <Button variant="secondary" onClick={() => invoiceSheet.open()}>
          New invoice
        </Button>
      </div>
      <div className="flex flex-wrap gap-x-4 px-4 pb-3 sm:px-5">
        <QuietLink to="/inbox">Review queue</QuietLink>
        <QuietLink to="/books?seg=documents">Source archive</QuietLink>
        <QuietLink to="/books?seg=credit-notes">Credit notes</QuietLink>
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-[12.5px] font-semibold text-accent">
            More filters
          </summary>
          <div className="flex flex-wrap gap-x-4">
            <QuietLink to="/books?seg=expenses">
              Advanced expense filters
            </QuietLink>
            <QuietLink to="/books?seg=invoices">
              Advanced invoice filters
            </QuietLink>
          </div>
        </details>
      </div>

      <div className="space-y-2.5 px-4 pb-3 sm:px-5">
        <SegmentedControl
          label="Document type"
          options={[
            { value: 'all' as const, label: 'All' },
            { value: 'acquisitions' as const, label: 'Acquisitions' },
            { value: 'sales' as const, label: 'Sales' },
          ]}
          value={query.type}
          onChange={(type: RegisterType) =>
            setFilter('type', type === 'all' ? null : type)
          }
        />
        <SearchInput
          value={query.q}
          onChange={(q) => setFilter('q', q === '' ? null : q)}
          placeholder="Counterparty or invoice number"
          aria-label="Search documents"
        />
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <label className="flex flex-col gap-1 text-[11px] text-ink-2">
            From
            <input
              type="date"
              value={query.from ?? ''}
              onChange={(e) => setFilter('from', e.target.value || null)}
              className="min-h-11 rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-ink-2">
            To
            <input
              type="date"
              value={query.to ?? ''}
              onChange={(e) => setFilter('to', e.target.value || null)}
              className="min-h-11 rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-ink-2">
            Status
            <select
              value={query.status}
              onChange={(e) =>
                setFilter(
                  'status',
                  e.target.value === 'all' ? null : e.target.value,
                )
              }
              className="min-h-11 rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
            >
              <option value="all">All</option>
              {STATUS_FILTERS.filter((s) => s !== 'all').map((s) => (
                <option key={s} value={s}>
                  {LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-ink-2">
            Rows
            <select
              value={query.pageSize}
              onChange={(e) =>
                setFilter(
                  'size',
                  e.target.value === '10' ? null : e.target.value,
                )
              }
              className="min-h-11 rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-h-11 items-center gap-2 text-[12px] text-ink-2">
            <input
              type="checkbox"
              checked={query.includeCancelled}
              onChange={(e) =>
                setFilter('cancelled', e.target.checked ? '1' : null)
              }
            />
            Include cancelled
          </label>
          {restrictionsPresent && (
            <button
              type="button"
              onClick={reset}
              className="min-h-11 px-1 text-[12px] font-semibold text-accent"
            >
              Reset
            </button>
          )}
        </div>
        {query.counterpartyId !== null && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              Counterparty:{' '}
              {names.get(query.counterpartyId) ?? `#${query.counterpartyId}`}
            </span>
            <button
              type="button"
              className="min-h-11 px-2 font-semibold text-accent"
              onClick={() => setFilter('counterparty', null)}
            >
              Clear counterparty
            </button>
          </div>
        )}
        {rangeProblem(query) !== null && (
          <p role="alert" className="text-[12px] font-semibold text-err">
            {rangeProblem(query)}
          </p>
        )}
      </div>

      {/* An auxiliary read that search or source previews depend on must be
          visible, not silently degraded. */}
      {entitiesQ.isError && (
        <div className="px-4 sm:px-5">
          <LoadError
            message="Counterparty names could not be loaded — rows show ids instead."
            onRetry={() => void entitiesQ.refetch()}
          />
        </div>
      )}
      {docsQ.isError && (
        <div className="px-4 sm:px-5">
          <LoadError
            message="Source documents are unavailable — the archive could not be loaded."
            onRetry={() => void docsQ.refetch()}
          />
        </div>
      )}
      {expensesQ.isError && (
        <div className="px-4 sm:px-5">
          <LoadError
            message={
              expensesQ.error instanceof Error
                ? expensesQ.error.message
                : 'Failed to load acquisitions'
            }
            onRetry={() => void expensesQ.refetch()}
          />
        </div>
      )}
      {invoicesQ.isError && (
        <div className="px-4 sm:px-5">
          <LoadError
            message={
              invoicesQ.error instanceof Error
                ? invoicesQ.error.message
                : 'Failed to load sales'
            }
            onRetry={() => void invoicesQ.refetch()}
          />
        </div>
      )}

      {!rowsReady && !incomplete && <SkeletonRows count={5} />}

      <div ref={rootRef} tabIndex={-1} className="mt-1 outline-none">
        {rowsReady && searchReady && (
          <p className="px-4 pb-2 text-[12px] text-ink-2 sm:px-5">
            {filtered.length === 0
              ? '0 documents'
              : `Showing ${pageWin.start + 1}–${pageWin.end} of ${filtered.length} documents`}
          </p>
        )}
        {rowsReady && searchPending && (
          <p
            aria-busy="true"
            className="px-4 pb-2 text-[12px] text-ink-2 sm:px-5"
          >
            Searching by counterparty name…
          </p>
        )}

        {filtered.length > 0 && (
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            <table role="table" className="w-full border-collapse text-left">
              <thead
                role="rowgroup"
                className="sr-only md:not-sr-only md:table-header-group"
              >
                <tr className="border-b border-line bg-fill text-[11px] text-ink-2">
                  <th
                    scope="col"
                    role="columnheader"
                    className="px-3 py-2 font-medium"
                  >
                    Counterparty / number
                  </th>
                  <th
                    scope="col"
                    role="columnheader"
                    className="px-3 py-2 font-medium"
                  >
                    Date
                  </th>
                  <th
                    scope="col"
                    role="columnheader"
                    className="px-3 py-2 font-medium"
                  >
                    Type
                  </th>
                  <th
                    scope="col"
                    role="columnheader"
                    className="px-3 py-2 text-right font-medium"
                  >
                    Amount
                  </th>
                  <th
                    scope="col"
                    role="columnheader"
                    className="px-3 py-2 font-medium"
                  >
                    Status
                  </th>
                  <th
                    scope="col"
                    role="columnheader"
                    className="px-3 py-2 font-medium"
                  >
                    Source
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {pageRows.map((row) => (
                  <tr
                    role="row"
                    key={row.key}
                    className="grid grid-cols-[minmax(0,1fr)_60px] border-b border-line last:border-b-0 md:table-row md:hover:bg-fill"
                  >
                    <td
                      role="cell"
                      className="col-start-1 row-start-1 min-w-0 px-4 pt-3 md:table-cell md:px-3 md:py-2.5"
                    >
                      <Link
                        to={row.to}
                        state={originState}
                        {...{ [POSITION_ROW]: row.key }}
                        className="block min-h-11 md:min-h-0"
                      >
                        <span
                          title={nameOf(row)}
                          className="line-clamp-2 text-[13.5px] font-semibold [overflow-wrap:anywhere]"
                        >
                          {nameOf(row)}
                        </span>
                        {row.number !== null && row.number.trim() !== '' && (
                          <span className="mt-0.5 block text-[11.5px] text-ink-2 [overflow-wrap:anywhere]">
                            {row.number}
                          </span>
                        )}
                        <span className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-ink-2 md:hidden">
                          <TypeCell row={row} /> · {shortDate(row.date)}
                          <RowStatus row={row} />
                        </span>
                      </Link>
                    </td>
                    <td
                      role="cell"
                      className="hidden px-3 py-2.5 text-[12px] text-ink-2 md:table-cell"
                    >
                      {shortDate(row.date)}
                    </td>
                    <td
                      role="cell"
                      className="hidden px-3 py-2.5 text-[12px] text-ink-2 md:table-cell"
                    >
                      <TypeCell row={row} />
                    </td>
                    <td
                      role="cell"
                      className="col-start-1 row-start-2 min-w-0 px-4 pb-3 pt-1 md:table-cell md:px-3 md:py-2.5 md:text-right"
                    >
                      <AmountText
                        cents={row.amountCents}
                        currency={row.currency}
                        className="max-w-full text-[13.5px] [overflow-wrap:anywhere]"
                      />
                    </td>
                    <td
                      role="cell"
                      className="hidden px-3 py-2.5 md:table-cell"
                    >
                      <RowStatus row={row} />
                    </td>
                    <td
                      role="cell"
                      className="col-start-2 row-span-2 row-start-1 flex items-center justify-center pr-3 md:table-cell md:px-3 md:py-1.5"
                    >
                      <span className="sr-only">Source</span>
                      <SourceCell
                        source={sourceFor(row, archive)}
                        label={`Open document preview: ${nameOf(row)} ${row.number ?? row.id}`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div
              role="group"
              aria-label="Document totals"
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-line px-4 py-3 text-[12px]"
            >
              <KindTotal
                label="Acquisitions"
                state={expenseState}
                included={includesKind('acquisitions')}
                totals={formatNeutralTotals(totals.acquisitions)}
              />
              <KindTotal
                label="Sales"
                state={invoiceState}
                included={includesKind('sales')}
                totals={formatNeutralTotals(totals.sales)}
              />
              {totalsComplete && (
                <span className="text-[11px] text-ink-2">
                  Totals for all matching documents across pages, including
                  unposted items when shown.
                </span>
              )}
            </div>
            {pageWin.pageCount > 1 && (
              <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2">
                <Button
                  variant="secondary"
                  disabled={pageWin.page <= 1}
                  onClick={() => setPage(pageWin.page - 1)}
                >
                  ‹ Prev
                </Button>
                <span className="text-[12px] text-ink-2">
                  Page {pageWin.page} of {pageWin.pageCount}
                </span>
                <Button
                  variant="secondary"
                  disabled={pageWin.page >= pageWin.pageCount}
                  onClick={() => setPage(pageWin.page + 1)}
                >
                  Next ›
                </Button>
              </div>
            )}
          </div>
        )}

        {rowsReady && searchReady && filtered.length === 0 && (
          <div className="rounded-lg border border-line bg-surface">
            {restrictionsPresent ? (
              <EmptyState
                icon="🔎"
                title="No documents match"
                hint="Clear a filter or search to see the register again."
                action={
                  <Button variant="secondary" onClick={reset}>
                    Reset filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon="📄"
                title="No documents yet"
                hint="Upload a document, or enter a purchase or a sales invoice."
                action={
                  <Button onClick={() => uploadSheet.open()}>Upload</Button>
                }
              />
            )}
          </div>
        )}
      </div>

      {expenseSheet.epoch > 0 && (
        <NewExpenseSheet
          key={`expense-${expenseSheet.epoch}`}
          open={expenseSheet.isOpen}
          onOpenChange={(o) => !o && expenseSheet.close()}
        />
      )}
      {invoiceSheet.epoch > 0 && (
        <NewInvoiceSheet
          key={`invoice-${invoiceSheet.epoch}`}
          open={invoiceSheet.isOpen}
          onOpenChange={(o) => !o && invoiceSheet.close()}
        />
      )}
      {uploadSheet.epoch > 0 && (
        <UploadDocumentSheet
          key={`upload-${uploadSheet.epoch}`}
          open={uploadSheet.isOpen}
          onOpenChange={(o) => !o && uploadSheet.close()}
        />
      )}
    </div>
  );
}

import { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useAccounts } from '../reference/queries';
import {
  ACCOUNT_TYPES,
  type Account,
  type AccountType,
} from '../reference/api';
import { LargeTitleHeader } from '../shell/Headers';
import { Chip } from '../ui/Chip';
import { EmptyState, SkeletonRows } from '../ui/Feedback';
import { ListGroup, ListRow } from '../ui/List';
import { LoadError } from '../ui/LoadError';
import { SearchInput } from '../ui/SearchInput';

/**
 * /settings/accounts — the authoritative chart of accounts, READ ONLY.
 *
 * These are the kernel-owned rows exactly as GET /api/accounts returns them:
 * code, name, type, currency and the system-managed flag. No balance, turnover,
 * activity count, numbering or hierarchy is shown, because the API does not
 * return one — and none supports creating or editing an account.
 */

const PAGE_SIZES = [10, 25, 50] as const;
type PageSize = (typeof PAGE_SIZES)[number];
const DEFAULT_SIZE: PageSize = 10;

const TYPE_LABEL: Record<AccountType, string> = {
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  revenue: 'Revenue',
  expense: 'Expense',
};

function parseSize(raw: string | null): PageSize {
  const n = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
  return n !== null && (PAGE_SIZES as readonly number[]).includes(n)
    ? (n as PageSize)
    : DEFAULT_SIZE;
}

function parsePage(raw: string | null): number {
  return raw !== null && /^\d+$/.test(raw) && Number(raw) >= 1
    ? Number(raw)
    : 1;
}

function parseType(raw: string | null): AccountType | 'all' {
  return (ACCOUNT_TYPES as readonly string[]).includes(raw ?? '')
    ? (raw as AccountType)
    : 'all';
}

/** A tiny window helper for this one list. */
function pageWindow(total: number, size: number, requested: number) {
  const pageCount = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, requested), pageCount);
  const start = (page - 1) * size;
  return { page, pageCount, start, end: Math.min(start + size, total) };
}

const norm = (s: string) => s.trim().toLowerCase();

function matchesQuery(account: Account, q: string): boolean {
  const needle = norm(q);
  if (needle === '') return true;
  return (
    norm(account.code).includes(needle) || norm(account.name).includes(needle)
  );
}

export function AccountsScreen() {
  const [params, setParams] = useSearchParams();
  // Every write keeps this entry's own history state (origin records).
  const { state } = useLocation();
  const q = params.get('q') ?? '';
  const type = parseType(params.get('type'));
  const size = parseSize(params.get('size'));
  const requestedPage = parsePage(params.get('page'));
  const accountsQ = useAccounts();

  const setFilter = (mutate: (p: URLSearchParams) => void) => {
    const p = new URLSearchParams(params);
    mutate(p);
    p.delete('page');
    setParams(p, { replace: true, state });
  };
  const setQ = (next: string) =>
    setFilter((p) => (next === '' ? p.delete('q') : p.set('q', next)));
  const setType = (next: AccountType | 'all') =>
    setFilter((p) => (next === 'all' ? p.delete('type') : p.set('type', next)));
  const setSize = (next: PageSize) =>
    setFilter((p) =>
      next === DEFAULT_SIZE ? p.delete('size') : p.set('size', String(next)),
    );
  const setPage = (page: number) => {
    const p = new URLSearchParams(params);
    if (page === 1) p.delete('page');
    else p.set('page', String(page));
    setParams(p, { state });
  };

  const rows = (accountsQ.data ?? []).filter(
    (a) => (type === 'all' || a.type === type) && matchesQuery(a, q),
  );
  const pageWin = pageWindow(rows.length, size, requestedPage);
  const pageRows = rows.slice(pageWin.start, pageWin.end);

  // Clamp a page that the answered list cannot hold; a pending read proves
  // nothing, so it never rewrites the address.
  useEffect(() => {
    if (!accountsQ.isSuccess || pageWin.page === requestedPage) return;
    const p = new URLSearchParams(params);
    if (pageWin.page === 1) p.delete('page');
    else p.set('page', String(pageWin.page));
    setParams(p, { replace: true, state });
  }, [
    accountsQ.isSuccess,
    pageWin.page,
    requestedPage,
    params,
    setParams,
    state,
  ]);

  const restricted = q !== '' || type !== 'all';

  return (
    <div className="mx-auto max-w-4xl pb-8">
      <LargeTitleHeader title="Accounts" />
      <div className="space-y-2.5 px-4 pb-3 sm:px-5">
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <div className="min-w-[12rem] flex-1">
            <SearchInput
              value={q}
              onChange={setQ}
              placeholder="Code or name"
              aria-label="Search accounts"
            />
          </div>
          <label className="flex flex-col gap-1 text-[11px] text-ink-2">
            Type
            <select
              value={type}
              onChange={(e) =>
                setType(
                  parseType(e.target.value === 'all' ? null : e.target.value),
                )
              }
              className="min-h-11 rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
            >
              <option value="all">All types</option>
              {ACCOUNT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11px] text-ink-2">
            Rows
            <select
              value={size}
              onChange={(e) => setSize(parseSize(e.target.value))}
              className="min-h-11 rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
            >
              {PAGE_SIZES.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
        </div>
        {accountsQ.isSuccess && rows.length > 0 && (
          <p className="text-[12px] text-ink-2">
            {`Showing ${pageWin.start + 1}–${pageWin.end} of ${rows.length} accounts`}
          </p>
        )}
      </div>

      {accountsQ.isPending && <SkeletonRows count={5} />}
      {accountsQ.isError && (
        <LoadError
          message={
            accountsQ.error instanceof Error
              ? accountsQ.error.message
              : 'Failed to load the chart of accounts'
          }
          onRetry={() => void accountsQ.refetch()}
        />
      )}

      {accountsQ.isSuccess && rows.length === 0 && (
        <div className="rounded-lg border border-line bg-surface">
          {restricted ? (
            <EmptyState
              icon="⌕"
              title="No accounts match"
              hint="Clear the search or the type filter."
              action={
                <button
                  type="button"
                  onClick={() => {
                    const p = new URLSearchParams(params);
                    p.delete('q');
                    p.delete('type');
                    p.delete('page');
                    setParams(p, { replace: true, state });
                  }}
                  className="min-h-11 px-2 text-[13px] font-semibold text-accent"
                >
                  Clear filters
                </button>
              }
            />
          ) : (
            <EmptyState
              icon="📒"
              title="No accounts yet"
              hint="The chart of accounts is maintained by the system; nothing is created here."
            />
          )}
        </div>
      )}

      {pageRows.length > 0 && (
        <>
          <ListGroup>
            {pageRows.map((account) => (
              <ListRow
                key={account.id}
                to={`/settings/accounts/${encodeURIComponent(account.code)}`}
                title={
                  <span className="[overflow-wrap:anywhere]">
                    <span className="mr-2 font-mono text-[13px] text-ink-2">
                      {account.code}
                    </span>
                    {account.name}
                  </span>
                }
                subtitle={
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Chip tone="muted">{TYPE_LABEL[account.type]}</Chip>
                    {account.currency !== null && (
                      <span className="text-[11px] text-ink-2">
                        {account.currency}
                      </span>
                    )}
                    {account.is_system && (
                      <span className="text-[11px] text-ink-2">
                        System-managed
                      </span>
                    )}
                  </span>
                }
              />
            ))}
          </ListGroup>
          {pageWin.pageCount > 1 && (
            <div className="mx-3.5 mb-3.5 flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={pageWin.page <= 1}
                onClick={() => setPage(pageWin.page - 1)}
                className="inline-flex min-h-11 items-center px-2 text-[13px] font-semibold text-accent disabled:opacity-40"
              >
                ‹ Prev
              </button>
              <span className="text-[12px] text-ink-2">
                Page {pageWin.page} of {pageWin.pageCount}
              </span>
              <button
                type="button"
                disabled={pageWin.page >= pageWin.pageCount}
                onClick={() => setPage(pageWin.page + 1)}
                className="inline-flex min-h-11 items-center px-2 text-[13px] font-semibold text-accent disabled:opacity-40"
              >
                Next ›
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

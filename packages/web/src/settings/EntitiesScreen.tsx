import { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useSeg } from '../lib/useSeg';
import { useSheet } from '../lib/useSheet';
import {
  ALL_SEGMENT_ROLE_HINT,
  ENTITY_SEGMENTS,
  entityMatchesQuery,
  identifierOf,
  ROLE_LABEL,
  ROLE_TONE,
  SEGMENT_DEFAULT_ROLE,
  segmentEntities,
  type EntitySegment,
} from '../queries/settings';
import { useEntities } from '../queries/shared';
import { LargeTitleHeader } from '../shell/Headers';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { EmptyState, SkeletonRows } from '../ui/Feedback';
import { ListGroup, ListRow } from '../ui/List';
import { LoadError } from '../ui/LoadError';
import { SearchInput } from '../ui/SearchInput';
import { SegmentedControl } from '../ui/SegmentedControl';
import { CreateEntitySheet } from './CreateEntitySheet';

/**
 * /settings/entities — the counterparty directory (rollout packet 05a).
 *
 * Compactly lists name + role + country (+ the registration key when the
 * read actually supplies identifiers — never invented), with understandable
 * role filters including the ADR-0036 team roles: employees and directors
 * are reimbursement claimants, not suppliers. Bounded pagination is backed
 * by the URL; a filter edit returns to page 1 in the SAME write, so Back
 * keeps an earlier filter+page entry, and a still-loading read never clamps
 * a deep page.
 */

const PAGE_SIZES = [10, 25, 50] as const;
type PageSize = (typeof PAGE_SIZES)[number];
const DEFAULT_PAGE_SIZE: PageSize = 10;

function parsePageSize(raw: string | null): PageSize {
  const n = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
  return n !== null && (PAGE_SIZES as readonly number[]).includes(n)
    ? (n as PageSize)
    : DEFAULT_PAGE_SIZE;
}

function parsePage(raw: string | null): number {
  return raw !== null && /^\d+$/.test(raw) && Number(raw) >= 1
    ? Number(raw)
    : 1;
}

/** A tiny window helper for this one list — not the Documents register. */
function pageWindow(total: number, size: number, requested: number) {
  const pageCount = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, requested), pageCount);
  const start = (page - 1) * size;
  return { page, pageCount, start, end: Math.min(start + size, total) };
}

export function EntitiesScreen() {
  const [seg, setSeg] = useSeg<EntitySegment>(ENTITY_SEGMENTS, 'all', ['page']);
  const [params, setParams] = useSearchParams();
  // Every write keeps this entry's own history state (an origin record,
  // issue #252) — the same contract as useSeg and useSetFilterParam.
  const { state } = useLocation();
  const q = params.get('q') ?? '';
  const size = parsePageSize(params.get('size'));
  const requestedPage = parsePage(params.get('page'));
  // The segment is captured as the sheet payload AT OPEN TIME (issue #264):
  // each open (epoch-keyed remount) starts from the role of the segment it
  // was opened on, never from a live/previous segment.
  const create = useSheet<EntitySegment>();
  const openCreate = () => create.open(seg);
  const openedFrom = create.payload ?? 'all';
  const entitiesQ = useEntities();

  /** Filter edits are one write and return to page 1 atomically. */
  const setFilter = (mutate: (p: URLSearchParams) => void) => {
    const p = new URLSearchParams(params);
    mutate(p);
    p.delete('page');
    setParams(p, { replace: true, state });
  };
  const setQ = (next: string) =>
    setFilter((p) => (next === '' ? p.delete('q') : p.set('q', next)));
  const setSize = (next: PageSize) =>
    setFilter((p) =>
      next === DEFAULT_PAGE_SIZE
        ? p.delete('size')
        : p.set('size', String(next)),
    );
  const setPage = (page: number) => {
    const p = new URLSearchParams(params);
    if (page === 1) p.delete('page');
    else p.set('page', String(page));
    setParams(p, { state });
  };

  const rows = segmentEntities(entitiesQ.data ?? [], seg).filter((e) =>
    entityMatchesQuery(e, q),
  );
  const pageWin = pageWindow(rows.length, size, requestedPage);
  const pageRows = rows.slice(pageWin.start, pageWin.end);

  // Clamp an out-of-range page only once the read has answered: a pending
  // read proves nothing about how many counterparties there are.
  useEffect(() => {
    if (!entitiesQ.isSuccess || pageWin.page === requestedPage) return;
    const p = new URLSearchParams(params);
    if (pageWin.page === 1) p.delete('page');
    else p.set('page', String(pageWin.page));
    setParams(p, { replace: true, state });
  }, [
    entitiesQ.isSuccess,
    pageWin.page,
    requestedPage,
    params,
    setParams,
    state,
  ]);

  return (
    <div className="mx-auto max-w-4xl pb-8">
      <LargeTitleHeader
        title="Counterparties"
        trailing={
          <Button variant="secondary" onClick={openCreate}>
            ＋ Add
          </Button>
        }
      />
      <div className="space-y-2.5 px-4 pb-3 sm:px-5">
        <SegmentedControl
          label="Filter by role"
          options={[
            { value: 'all' as const, label: 'All' },
            { value: 'suppliers' as const, label: 'Suppliers' },
            { value: 'customers' as const, label: 'Customers' },
            { value: 'team' as const, label: 'Team' },
          ]}
          value={seg}
          onChange={setSeg}
        />
        {seg === 'team' && (
          <p className="text-[12px] text-ink-2">
            Employees and directors are the people a paid receipt can be
            reimbursed to — they are not suppliers.
          </p>
        )}
        <SearchInput
          value={q}
          onChange={setQ}
          placeholder="Search counterparties"
          aria-label="Search counterparties"
        />
        {entitiesQ.isSuccess && rows.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] text-ink-2">
              {`Showing ${pageWin.start + 1}–${pageWin.end} of ${rows.length} counterparties`}
            </p>
            <label className="flex min-h-11 items-center gap-2 text-[11px] text-ink-2">
              Rows
              <select
                value={size}
                onChange={(e) => setSize(parsePageSize(e.target.value))}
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
        )}
      </div>
      {entitiesQ.isPending ? (
        <SkeletonRows count={4} />
      ) : entitiesQ.isError ? (
        <LoadError
          message={
            entitiesQ.error instanceof Error
              ? entitiesQ.error.message
              : 'Failed to load counterparties'
          }
          onRetry={() => void entitiesQ.refetch()}
        />
      ) : rows.length === 0 ? (
        seg === 'team' && q === '' ? (
          <EmptyState
            icon="👥"
            title="No team members yet"
            hint="Add an employee or director so they appear in the claimant dropdown when a receipt is uploaded for reimbursement (who paid — reimburse them)."
            action={<Button onClick={openCreate}>Add employee</Button>}
          />
        ) : (
          <EmptyState
            icon="👥"
            title={
              q !== '' || seg !== 'all'
                ? 'Nothing matches'
                : 'No counterparties yet'
            }
            hint={
              q !== '' || seg !== 'all'
                ? 'Try another role or search term.'
                : 'Suppliers and customers are created automatically when documents and bank lines are booked; employees and directors (reimbursement claimants) are added here.'
            }
            action={<Button onClick={openCreate}>Add counterparty</Button>}
          />
        )
      ) : (
        <>
          <ListGroup>
            {pageRows.map((e) => {
              // The list read need not include identifiers; when it does,
              // show the stored registration key — never an inferred one.
              const registrationKey = identifierOf(e, 'registration_key');
              return (
                <ListRow
                  key={e.id}
                  to={`/settings/entities/${e.id}`}
                  title={
                    <span
                      className="line-clamp-2 [overflow-wrap:anywhere]"
                      title={e.name}
                    >
                      {e.name}
                    </span>
                  }
                  subtitle={
                    <span className="[overflow-wrap:anywhere]">
                      {[e.country, registrationKey]
                        .filter((part): part is string => Boolean(part))
                        .join(' · ')}
                    </span>
                  }
                  chip={
                    <Chip tone={ROLE_TONE[e.role]}>{ROLE_LABEL[e.role]}</Chip>
                  }
                />
              );
            })}
          </ListGroup>
          {pageWin.pageCount > 1 && (
            <div className="mx-3.5 mb-3.5 flex items-center justify-between gap-2">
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
        </>
      )}
      {create.epoch > 0 && (
        <CreateEntitySheet
          key={create.epoch}
          open={create.isOpen}
          onClose={create.close}
          defaultRole={SEGMENT_DEFAULT_ROLE[openedFrom]}
          roleHint={openedFrom === 'all' ? ALL_SEGMENT_ROLE_HINT : undefined}
        />
      )}
    </div>
  );
}

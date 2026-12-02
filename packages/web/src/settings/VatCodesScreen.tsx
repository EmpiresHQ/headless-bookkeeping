import { useId, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useVatCodes } from '../reference/queries';
import {
  formatDay,
  formatVatRate,
  isCalendarDay,
  todayIso,
  VAT_DIRECTIONS,
  type VatCodeDirection,
  type VatCodeEntry,
} from '../reference/api';
import { useScreenEntry } from '../lib/screenEntry';
import { LargeTitleHeader } from '../shell/Headers';
import { Chip } from '../ui/Chip';
import { EmptyState, SkeletonRows } from '../ui/Feedback';
import { LoadError } from '../ui/LoadError';
import { SearchInput } from '../ui/SearchInput';

/**
 * /settings/vat-codes — the active plugin's VAT directory, READ ONLY.
 *
 * Everything shown comes from GET /api/vat-codes?on=… : the code's label and
 * purpose, its plugin-declared lifecycle, the plugin's dated/static rate basis,
 * the rate the PLUGIN answers for the requested day, and the plugin's own
 * capabilities/limitations. The client never computes a rate, keeps no EU
 * list, and never turns a directory entry into a manual tax choice.
 */

const PAGE_SIZES = [10, 25, 50] as const;
type PageSize = (typeof PAGE_SIZES)[number];
const DEFAULT_SIZE: PageSize = 10;

const DIRECTION_LABEL: Record<VatCodeDirection, string> = {
  output: 'Output',
  input: 'Input',
  reverse_charge: 'Reverse charge',
  none: 'No VAT reporting',
};

const BASIS_NOTE: Record<'dated' | 'static', string> = {
  dated: 'Dated — the rate in force on this day',
  static:
    'Static — the current value; historical periods for this code are not implemented',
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

function parseDirection(raw: string | null): VatCodeDirection | 'all' {
  return (VAT_DIRECTIONS as readonly string[]).includes(raw ?? '')
    ? (raw as VatCodeDirection)
    : 'all';
}

function pageWindow(total: number, size: number, requested: number) {
  const pageCount = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, requested), pageCount);
  const start = (page - 1) * size;
  return { page, pageCount, start, end: Math.min(start + size, total) };
}

function matchesQuery(entry: VatCodeEntry, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (needle === '') return true;
  return (
    entry.code.toLowerCase().includes(needle) ||
    entry.label.toLowerCase().includes(needle) ||
    entry.purpose.toLowerCase().includes(needle)
  );
}

/** One code, with a keyboard-operable disclosure for its purpose/return facts. */
function VatCodeRow({ entry }: { entry: VatCodeEntry }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const kernel = entry.owner === 'kernel';
  return (
    <div className="border-b border-line last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={detailId}
        className="flex min-h-11 w-full items-start gap-3 px-3.5 py-2.5 text-left hover:bg-fill"
      >
        <span className="min-w-0 flex-1">
          <span className="block font-mono text-[12px] text-ink-2">
            {entry.code}
          </span>
          <span className="block text-[13.5px] font-semibold [overflow-wrap:anywhere]">
            {entry.label}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-1.5">
            <Chip tone="muted">{DIRECTION_LABEL[entry.direction]}</Chip>
            {entry.lifecycle === 'recognized' && (
              <Chip tone="muted">
                reference only — not assigned automatically
              </Chip>
            )}
            {entry.lifecycle === 'legacy' && (
              <Chip tone="warn">legacy — kept for existing documents</Chip>
            )}
            {kernel && <Chip tone="muted">kernel sentinel</Chip>}
          </span>
        </span>
        <span className="flex-none text-right">
          <span className="block text-[14px] font-semibold tabular-nums">
            {formatVatRate(entry.rate.value)}
          </span>
          <span className="block text-[10.5px] text-ink-2">
            {entry.rate.basis}
          </span>
        </span>
        <span aria-hidden className="flex-none text-base text-chevron">
          {open ? '⌄' : '›'}
        </span>
      </button>
      {open && (
        <div
          id={detailId}
          className="space-y-1.5 border-t border-line bg-fill/40 px-3.5 py-2.5 text-[12px]"
        >
          <p className="text-ink-2 [overflow-wrap:anywhere]">{entry.purpose}</p>
          <p className="text-[11.5px] text-ink-2">
            Rate basis: {BASIS_NOTE[entry.rate.basis]}
          </p>
          {kernel && (
            <p className="text-[11.5px] font-semibold text-ink-2">
              Kernel-owned, non-reportable sentinel — not a jurisdiction VAT
              regime.
            </p>
          )}
          <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11.5px] text-ink-2">
            <dt>Output base row</dt>
            <dd>{entry.return_rows.outputBaseRow ?? '—'}</dd>
            <dt>Output sub-row</dt>
            <dd>{entry.return_rows.outputSubRow ?? '—'}</dd>
            <dt>Acquisition row</dt>
            <dd>{entry.return_rows.acquisitionRow ?? '—'}</dd>
            <dt>VD code</dt>
            <dd>{entry.return_rows.vdCode ?? '—'}</dd>
          </dl>
          {entry.return_rows.review !== null && (
            <p className="text-[11.5px] text-warn">
              {entry.return_rows.review}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function VatCodesScreen() {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const rawOn = params.get('on');
  const on = rawOn !== null && isCalendarDay(rawOn) ? rawOn : todayIso();
  const q = params.get('q') ?? '';
  const direction = parseDirection(params.get('dir'));
  const size = parseSize(params.get('size'));
  const requestedPage = parsePage(params.get('page'));
  const vatQ = useVatCodes(on);
  useScreenEntry(true);

  const setFilter = (mutate: (p: URLSearchParams) => void) => {
    const p = new URLSearchParams(params);
    mutate(p);
    p.delete('page');
    setParams(p, { replace: true, state });
  };
  const setOn = (next: string) => {
    const p = new URLSearchParams(params);
    // The date is part of the answer, so the page returns to 1 with it.
    if (next === '' || next === todayIso()) p.delete('on');
    else p.set('on', next);
    p.delete('page');
    setParams(p, { replace: true, state });
  };
  const setQ = (next: string) =>
    setFilter((p) => (next === '' ? p.delete('q') : p.set('q', next)));
  const setDirection = (next: VatCodeDirection | 'all') =>
    setFilter((p) => (next === 'all' ? p.delete('dir') : p.set('dir', next)));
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

  const codes = vatQ.data?.codes ?? [];
  const rows = codes.filter(
    (c) =>
      (direction === 'all' || c.direction === direction) && matchesQuery(c, q),
  );
  const pageWin = pageWindow(rows.length, size, requestedPage);
  const pageRows = rows.slice(pageWin.start, pageWin.end);
  const plugin = vatQ.data?.plugin;
  // The OSS limitation is shown ONCE: the plugin's own limitations list is the
  // source; a short status line stands in only when it is not already said.
  const ossInLimitations =
    plugin?.capabilities.limitations.some((line) =>
      /\boss\b|one stop shop/i.test(line),
    ) ?? false;
  const showOssStatus =
    plugin !== undefined &&
    plugin.capabilities.oss === false &&
    !ossInLimitations;

  return (
    <div className="mx-auto max-w-4xl pb-8">
      <LargeTitleHeader title="VAT codes" />

      <div className="space-y-2.5 px-4 pb-3 sm:px-5">
        <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <label className="flex flex-col gap-1 text-[11px] text-ink-2">
            Rates on
            <input
              type="date"
              value={on}
              onChange={(e) => setOn(e.target.value)}
              className="min-h-11 rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
            />
          </label>
          <div className="min-w-[10rem] flex-1">
            <SearchInput
              value={q}
              onChange={setQ}
              placeholder="Code, label or meaning"
              aria-label="Search VAT codes"
            />
          </div>
          <label className="flex flex-col gap-1 text-[11px] text-ink-2">
            Direction
            <select
              value={direction}
              onChange={(e) =>
                setDirection(
                  parseDirection(
                    e.target.value === 'all' ? null : e.target.value,
                  ),
                )
              }
              className="min-h-11 rounded-md border border-line bg-surface px-2 text-[13px] text-ink"
            >
              <option value="all">All directions</option>
              {VAT_DIRECTIONS.map((d) => (
                <option key={d} value={d}>
                  {DIRECTION_LABEL[d]}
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
        {/* The day comes from the ANSWER — a pending or failed read never
            relabels the previous rates with a new date. */}
        {vatQ.data !== undefined && (
          <p className="text-[12px] text-ink-2">
            {rows.length === 0
              ? `Rates for ${formatDay(vatQ.data.as_of)} · no codes match`
              : `Rates for ${formatDay(vatQ.data.as_of)} · showing ${pageWin.start + 1}–${pageWin.end} of ${rows.length} codes`}
          </p>
        )}
        {vatQ.isPending && (
          <p aria-busy="true" className="text-[12px] text-ink-2">
            {`Loading the codes for ${formatDay(on)}…`}
          </p>
        )}
      </div>

      {plugin !== undefined && !plugin.statutory && (
        <div className="px-4 pb-3 sm:px-5">
          <div
            role="status"
            className="rounded-lg border border-warn/40 bg-warn-bg px-3.5 py-2.5 text-[12.5px] text-warn"
          >
            <p className="font-semibold">
              Neutral fallback — not a jurisdiction implementation
            </p>
            {plugin.note !== null && <p className="mt-0.5">{plugin.note}</p>}
            <p className="mt-0.5">
              Plugin: {plugin.id}
              {plugin.jurisdiction !== null
                ? ` · jurisdiction ${plugin.jurisdiction}`
                : ''}
            </p>
          </div>
        </div>
      )}

      {plugin !== undefined &&
        (showOssStatus || plugin.capabilities.limitations.length > 0) && (
          <section className="px-4 pb-3 sm:px-5">
            <h2 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2">
              Limitations of this implementation
            </h2>
            <ul className="list-disc space-y-1 rounded-lg border border-line bg-surface px-6 py-2.5 text-[12px] text-ink-2">
              {showOssStatus && <li>One Stop Shop (OSS): not supported.</li>}
              {plugin.capabilities.limitations.map((line) => (
                <li key={line} className="[overflow-wrap:anywhere]">
                  {line}
                </li>
              ))}
            </ul>
          </section>
        )}

      {vatQ.isPending && <SkeletonRows count={5} />}
      {vatQ.isError && (
        <div className="px-4 sm:px-5">
          <LoadError
            message={
              vatQ.error instanceof Error
                ? vatQ.error.message
                : 'Failed to load the VAT codes'
            }
            onRetry={() => void vatQ.refetch()}
          />
        </div>
      )}

      {vatQ.isSuccess && rows.length === 0 && (
        <div className="px-4 sm:px-5">
          <div className="rounded-lg border border-line bg-surface">
            <EmptyState
              icon="⌕"
              title="No codes match"
              hint="Clear the search or the direction filter."
            />
          </div>
        </div>
      )}

      {pageRows.length > 0 && (
        <div className="px-4 sm:px-5">
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            {pageRows.map((entry) => (
              <VatCodeRow key={entry.code} entry={entry} />
            ))}
          </div>
          {pageWin.pageCount > 1 && (
            <div className="mt-2 flex items-center justify-between gap-2">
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
        </div>
      )}
    </div>
  );
}

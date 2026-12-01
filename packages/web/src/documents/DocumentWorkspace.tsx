import { useEffect, useState, type ReactNode } from 'react';
import { DocumentSourcePane } from '../inbox/DocumentSourcePane';
import { SegmentedControl } from '../ui/SegmentedControl';

/**
 * The accountant's document workspace (rollout packet 04a) — LAYOUT ONLY.
 *
 * Facts, the source evidence and the record's actions sit side by side on a
 * desktop workspace; a phone gets an explicit Facts / Source switch instead
 * of a long scroll. The component owns no query, mutation or form state: the
 * screen keeps its guards, sheets and facts exactly as before, and passes
 * them here as slots.
 *
 * The source pane is mounted only where it is visible, so its fetch (and any
 * PDF work) never runs while the source is hidden, and no hidden copy adds
 * duplicate tab stops. `DocumentSourcePane` keeps its own viewer, cache,
 * focus and download behavior untouched (never reimplement pdf.js).
 */

export type WorkspaceView = 'facts' | 'source';

/** lg (1024px) — the same breakpoint the two-column layout starts at. */
const WIDE_QUERY = '(min-width: 1024px)';

/** True at/above the desktop breakpoint. jsdom has no matchMedia, so tests
 *  and non-browser renders get the phone layout. */
function useWideLayout(): boolean {
  const supported = typeof window.matchMedia === 'function';
  const [wide, setWide] = useState(
    () => supported && window.matchMedia(WIDE_QUERY).matches,
  );
  useEffect(() => {
    if (!supported) return;
    const mql = window.matchMedia(WIDE_QUERY);
    const onChange = () => setWide(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [supported]);
  return wide;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2">
        {title}
      </h3>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        {children}
      </div>
    </section>
  );
}

export function DocumentWorkspace({
  /** The record's readable title: counterparty · number/category. */
  title,
  /** Status chip (and any other inline identity facts). */
  status,
  /** The record's own amount, in its own currency. */
  amount,
  /** Period origin, refetch/rejection notices — full width above the body. */
  notices,
  /** Primary + secondary record actions, next to the facts. */
  actions,
  /** Fact rows (KeyValue) — the workspace frames them. */
  facts,
  /** Document/evidence rows: archive links, or the attach action. */
  documentRows,
  /** History rows; omitted when there is nothing honest to say. */
  history,
  /** The document's ledger entries section (packet 09b) — read-only. */
  entries,
  /** The source evidence to view (expense source / invoice original). */
  sourceDocumentId,
  sourceLabel = 'Source document',
}: {
  title: ReactNode;
  status: ReactNode;
  amount: ReactNode;
  notices?: ReactNode;
  actions?: ReactNode;
  facts: ReactNode;
  documentRows?: ReactNode;
  history?: ReactNode;
  /** Projected (draft/pending) or posted (read-only) entries. */
  entries?: ReactNode;
  sourceDocumentId: number | null;
  sourceLabel?: string;
}) {
  const wide = useWideLayout();
  const [view, setView] = useState<WorkspaceView>('facts');
  const hasSource = sourceDocumentId !== null;
  // Without a source there is nothing to switch to: the facts are never
  // hidden, whatever view a previous document left behind.
  const factsVisible = wide || !hasSource || view === 'facts';
  const sourceVisible = hasSource && (wide || view === 'source');

  return (
    <div className="mx-auto max-w-6xl pb-8">
      {notices}

      <header className="px-4 pb-3 pt-1 sm:px-5">
        <h2 className="text-[20px] font-semibold leading-tight [overflow-wrap:anywhere]">
          {title}
        </h2>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <span className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
            {status}
          </span>
          {/* A very large amount wraps between number and currency instead
              of overflowing the 320px layout; the digits stay exact. */}
          <div className="max-w-full text-right [overflow-wrap:anywhere]">
            {amount}
          </div>
        </div>
      </header>

      {hasSource && !wide && (
        <div className="px-4 pb-3 sm:px-5">
          <SegmentedControl
            label="Document view"
            options={[
              { value: 'facts' as const, label: 'Facts' },
              {
                value: 'source' as const,
                label:
                  sourceLabel === 'Source document' ? 'Source' : sourceLabel,
              },
            ]}
            value={view}
            onChange={(next: WorkspaceView) => setView(next)}
          />
        </div>
      )}

      <div
        className={`grid gap-4 px-4 pb-6 sm:px-5 ${
          hasSource ? 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]' : ''
        }`}
      >
        {/* Keep entries mounted while checking the source: the projection is
            owned by these saved facts, not by the visible phone tab. */}
        <div hidden={!factsVisible} className="min-w-0 space-y-4">
          {actions != null && (
            <div className="space-y-2 rounded-lg border border-line bg-surface p-3">
              {actions}
            </div>
          )}
          <Section title="Facts">{facts}</Section>
          {entries}
          {documentRows != null && (
            <Section title="Document">{documentRows}</Section>
          )}
          {history != null && <Section title="History">{history}</Section>}
        </div>

        {sourceVisible && (
          <div
            className={`min-w-0 ${
              wide
                ? 'lg:sticky lg:top-4 lg:h-[calc(100dvh-7rem)] lg:max-h-[56rem]'
                : 'h-[70dvh]'
            }`}
          >
            <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-line bg-surface">
              <h3 className="flex-none border-b border-line px-3 py-2 text-xs font-semibold">
                {sourceLabel}
              </h3>
              <div className="min-h-0 flex-1">
                <DocumentSourcePane
                  documentId={sourceDocumentId}
                  label={sourceLabel}
                  active={wide || view === 'source'}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

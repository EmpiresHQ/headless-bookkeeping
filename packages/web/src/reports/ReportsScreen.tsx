import { Link } from 'react-router-dom';
import { fmtCents, type ReportingPeriod } from '../api';
import { absoluteDateFromIso } from '../inbox/format';
import { useSheet } from '../lib/useSheet';
import {
  currentOpen,
  netVatLabel,
  oldestOpen,
  periodTitle,
  sortPeriodsNewestFirst,
  submissionLine,
  SUBMISSION_STATUS,
  useKmd,
  useSubmissionStates,
} from '../queries/reports';
import { useReportingPeriods } from '../queries/shared';
import { LargeTitleHeader } from '../shell/Headers';
import { Chip } from '../ui/Chip';
import { EmptyState, SkeletonRows } from '../ui/Feedback';
import { GroupHeader } from '../ui/GroupHeader';
import { ListGroup, ListRow } from '../ui/List';
import { LoadError } from '../ui/LoadError';
import { Button } from '../ui/Button';
import { NewPeriodSheet } from './NewPeriodSheet';

const dateRange = (p: Pick<ReportingPeriod, 'start_date' | 'end_date'>) =>
  `${absoluteDateFromIso(p.start_date)} – ${absoluteDateFromIso(p.end_date)}`;

/**
 * The CURRENT open period — the next action, not a solid-color billboard.
 *
 * The declaration line states exactly what is known: a loaded declaration's
 * live figure, a still-loading read, a cached figure that could not be
 * refreshed (never called "so far" as if it were live), or an unavailable
 * read with its own Retry. The link holds no button: Retry stays outside it.
 */
function CurrentPeriodCard({ period }: { period: ReportingPeriod }) {
  const kmdQ = useKmd(period.id);
  const net = kmdQ.data?.net_vat_due;
  const state: 'ready' | 'loading' | 'stale' | 'unavailable' =
    net === undefined
      ? kmdQ.isError
        ? 'unavailable'
        : 'loading'
      : kmdQ.isError
        ? 'stale'
        : 'ready';
  return (
    <section className="px-4 pb-3 sm:px-5">
      <p className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2">
        Current period
      </p>
      <div className="rounded-lg border border-line bg-surface">
        <Link
          to={`/reports/periods/${period.id}`}
          className="block p-4 hover:bg-fill/60"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 text-[17px] font-semibold [overflow-wrap:anywhere]">
              {periodTitle(period.name)}
            </span>
            <Chip tone="ok">open</Chip>
          </div>
          <p className="mt-0.5 text-[12.5px] text-ink-2">{dateRange(period)}</p>
          <p
            aria-busy={state === 'loading' || undefined}
            className={`mt-2 text-[13.5px] font-semibold tabular-nums [overflow-wrap:anywhere] ${
              state === 'unavailable' ? 'text-err' : 'text-accent'
            }`}
          >
            {state === 'ready' &&
              `${netVatLabel(net as number)} so far · ${fmtCents(Math.abs(net as number))} €`}
            {state === 'loading' && 'Loading the declaration…'}
            {state === 'stale' &&
              `${netVatLabel(net as number)} · ${fmtCents(Math.abs(net as number))} € (last loaded — not refreshed)`}
            {state === 'unavailable' &&
              'The live declaration could not be loaded.'}
          </p>
        </Link>
        {(state === 'stale' || state === 'unavailable') && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-1.5">
            <span className="text-[11.5px] text-ink-2">
              {state === 'stale'
                ? 'The figure above is from the last successful read.'
                : 'Open the period to review its documents, or retry.'}
            </span>
            <button
              type="button"
              onClick={() => void kmdQ.refetch()}
              className="inline-flex min-h-11 items-center px-1 text-[12.5px] font-semibold text-accent"
            >
              Retry
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** /reports — the periods list. Current open period as a hero; every other
 *  period one row with ONE honest status line: open / open — file first /
 *  the folded submission state (ADR-0037, asset §7 decision 6). */
export function ReportsScreen() {
  const periodsQ = useReportingPeriods();
  const newPeriod = useSheet();

  const periods = sortPeriodsNewestFirst(periodsQ.data ?? []);
  const current = currentOpen(periods);
  const oldest = oldestOpen(periods);
  const lockedIds = periods
    .filter((p) => p.status === 'locked')
    .map((p) => p.id);
  const submissionStates = useSubmissionStates(lockedIds);

  const rows = periods.filter((p) => p.id !== current?.id);
  const byYear = new Map<string, ReportingPeriod[]>();
  for (const p of rows) {
    const year = p.start_date.slice(0, 4);
    const bucket = byYear.get(year);
    if (bucket) bucket.push(p);
    else byYear.set(year, [p]);
  }

  const statusChipFor = (p: ReportingPeriod) => {
    if (p.status === 'open') {
      return p.id === oldest?.id && p.id !== current?.id ? (
        <Chip tone="warn">open — file first</Chip>
      ) : (
        <Chip tone="ok">open</Chip>
      );
    }
    const state = submissionStates.get(p.id);
    if (state === undefined) return <Chip tone="muted">locked</Chip>;
    return (
      <Chip tone={SUBMISSION_STATUS[state.status].tone}>
        {submissionLine(state)}
      </Chip>
    );
  };

  return (
    <div className="mx-auto max-w-4xl pb-8">
      <LargeTitleHeader
        title="Reports"
        trailing={
          <Button variant="secondary" onClick={() => newPeriod.open()}>
            + New period
          </Button>
        }
      />
      {periodsQ.isPending && <SkeletonRows count={4} />}
      {periodsQ.isError && (
        <LoadError
          message={
            periodsQ.error instanceof Error
              ? periodsQ.error.message
              : 'Failed to load periods'
          }
          onRetry={() => void periodsQ.refetch()}
        />
      )}
      {periodsQ.isSuccess && periods.length === 0 && (
        <EmptyState
          icon="📄"
          title="No reporting periods yet"
          hint="Open the first period to start collecting the VAT declaration"
          action={
            <Button onClick={() => newPeriod.open()}>Open first period</Button>
          }
        />
      )}
      {current != null && <CurrentPeriodCard period={current} />}
      {[...byYear.entries()].map(([year, ps]) => (
        <ListGroup
          key={year}
          label={<GroupHeader label={year} trailing={`${ps.length}`} />}
        >
          {ps.map((p) => (
            <ListRow
              key={p.id}
              to={`/reports/periods/${p.id}`}
              title={periodTitle(p.name)}
              subtitle={dateRange(p)}
              chip={statusChipFor(p)}
            />
          ))}
        </ListGroup>
      ))}
      {newPeriod.epoch > 0 && (
        <NewPeriodSheet
          key={newPeriod.epoch}
          open={newPeriod.isOpen}
          onOpenChange={(o) => !o && newPeriod.close()}
        />
      )}
    </div>
  );
}

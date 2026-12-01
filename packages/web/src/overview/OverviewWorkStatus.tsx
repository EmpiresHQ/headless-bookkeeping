import { Link } from 'react-router-dom';
import type { BankStatement } from '../api';
import {
  useBankStatements,
  useBankTransactions,
  useReconciliation,
} from '../queries/bank';
import { useReportingPeriods } from '../queries/shared';
import { Button } from '../ui/Button';

const panel = 'rounded-lg border border-line bg-surface';
const row =
  'flex min-h-11 items-center justify-between gap-3 border-t border-line px-4 py-3 text-[13px] hover:bg-fill';

function BankRow({ statement }: { statement: BankStatement }) {
  const transactions = useBankTransactions(statement.id);
  const reconciliation = useReconciliation(statement.id);
  const failed = transactions.isError || reconciliation.isError;
  const ready = transactions.isSuccess && reconciliation.isSuccess;
  const matched = new Set(
    (reconciliation.data ?? [])
      .filter((r) => r.reconStatus === 'matched')
      .map((r) => r.bankTransactionId),
  );
  const count = ready
    ? transactions.data.filter((t) => t.status === 'open' && !matched.has(t.id))
        .length
    : null;
  return (
    <div className="border-t border-line">
      <Link
        className={row.replace('border-t border-line', '')}
        to={`/bank/statements/${statement.id}`}
      >
        <span className="min-w-0">
          {statement.start_date} – {statement.end_date}
        </span>
        <span className="text-right text-ink-2">
          {failed
            ? 'Status unavailable'
            : count === null
              ? 'Checking…'
              : `${count} unmatched`}
        </span>
      </Link>
      {failed && (
        <Button
          variant="ghost"
          aria-label={`Retry reconciliation for statement ${statement.id}`}
          onClick={() => {
            void transactions.refetch();
            void reconciliation.refetch();
          }}
        >
          Retry
        </Button>
      )}
    </div>
  );
}

/** Counts stay per statement: the same canonical bank movement can appear in
 * multiple imports, so adding their counts would overstate outstanding work. */
export function OverviewWorkStatus() {
  const bank = useBankStatements();
  const periods = useReportingPeriods();
  const recent = [...(bank.data ?? [])]
    .sort((a, b) => b.uploaded_at - a.uploaded_at || b.id - a.id)
    .slice(0, 3);
  const open = (periods.data ?? [])
    .filter((p) => p.status === 'open')
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
  return (
    <div className="mt-4 grid items-start gap-4 md:grid-cols-2">
      <section className={panel}>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <h2 className="text-[13px] font-semibold">Bank reconciliation</h2>
          <Link
            className="inline-flex min-h-11 items-center text-[13px] text-accent"
            to="/bank"
          >
            All statements
          </Link>
        </div>
        {bank.isPending && (
          <p className="px-4 pb-4 text-sm text-ink-2" role="status">
            Loading statements…
          </p>
        )}
        {bank.isError && (
          <div role="alert" className="px-4 pb-4 text-sm text-err">
            Statements could not be loaded.{' '}
            <Button variant="ghost" onClick={() => void bank.refetch()}>
              Retry bank statements
            </Button>
          </div>
        )}
        {recent.map((statement) => (
          <BankRow key={statement.id} statement={statement} />
        ))}
        {bank.isSuccess && recent.length === 0 && (
          <p className="px-4 pb-4 text-sm text-ink-2">
            No statements imported.{' '}
            <Link
              className="inline-flex min-h-11 items-center text-accent"
              to="/bank/import"
            >
              Import a statement
            </Link>
          </p>
        )}
        {recent.length > 0 && (
          <p className="px-4 pb-3 text-[11px] text-ink-2">
            Latest three imports · unmatched counts are per statement.
          </p>
        )}
      </section>
      <section className={panel}>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <h2 className="text-[13px] font-semibold">Open reporting periods</h2>
          <Link
            className="inline-flex min-h-11 items-center text-[13px] text-accent"
            to="/reports"
          >
            All periods
          </Link>
        </div>
        {periods.isPending && (
          <p className="px-4 pb-4 text-sm text-ink-2" role="status">
            Loading periods…
          </p>
        )}
        {periods.isError && (
          <div role="alert" className="px-4 pb-4 text-sm text-err">
            Periods could not be loaded.{' '}
            <Button variant="ghost" onClick={() => void periods.refetch()}>
              Retry reporting periods
            </Button>
          </div>
        )}
        {open.slice(0, 3).map((p) => (
          <Link key={p.id} className={row} to={`/reports/periods/${p.id}`}>
            <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
            <span className="text-ink-2">
              {p.filed_at ? 'Filed · not locked' : 'Not filed'}
            </span>
          </Link>
        ))}
        {periods.isSuccess && open.length === 0 && (
          <p className="px-4 pb-4 text-sm text-ink-2">
            No open reporting periods in the loaded calendar.
          </p>
        )}
        {open.length > 3 && (
          <p className="px-4 pb-3 text-[11px] text-ink-2">
            Showing the oldest three of {open.length} open periods.
          </p>
        )}
      </section>
    </div>
  );
}

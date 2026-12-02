import { useParams } from 'react-router-dom';
import { HttpError } from '../auth';
import { useAccount } from '../reference/queries';
import { useScreenEntry } from '../lib/screenEntry';
import { ScreenHeader } from '../shell/Headers';
import { Chip } from '../ui/Chip';
import { EmptyState, SkeletonRows } from '../ui/Feedback';
import { KeyValue, READABLE } from '../ui/List';
import { LoadError, RefetchError } from '../ui/LoadError';
import type { AccountType } from '../reference/api';

const TYPE_LABEL: Record<AccountType, string> = {
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  revenue: 'Revenue',
  expense: 'Expense',
};

/**
 * /settings/accounts/:code — one account's stored metadata, and nothing more
 * (packet 07). The server has no balance/activity/selectability field here,
 * so none is shown; editing the chart is not an operation that exists.
 */
export function AccountScreen() {
  // react-router already decoded the segment: decoding again would corrupt a
  // literal '%' in a code and can throw on a malformed sequence.
  const { code: rawCode } = useParams();
  const code = rawCode ?? '';
  const accountQ = useAccount(code);
  useScreenEntry(!accountQ.isPending);

  const notFound =
    accountQ.isError &&
    accountQ.error instanceof HttpError &&
    accountQ.error.status === 404;

  return (
    <div className="mx-auto max-w-4xl pb-8">
      <ScreenHeader
        title={code === '' ? 'Account' : code}
        heading={code === '' ? 'Account' : `Account ${code}`}
        backTo="/settings/accounts"
      />
      <div className="px-4 sm:px-5">
        {accountQ.isError && !notFound && (
          <LoadError
            message={
              accountQ.error instanceof Error
                ? accountQ.error.message
                : 'Failed to load the account'
            }
            onRetry={() => void accountQ.refetch()}
          />
        )}
        {notFound && (
          <div className="rounded-lg border border-line bg-surface">
            <EmptyState
              icon="🔍"
              title="This account does not exist"
              hint="No row with this code is in the chart of accounts."
            />
          </div>
        )}
        {accountQ.isPending && <SkeletonRows count={4} />}
        {accountQ.data !== undefined && (
          <>
            <RefetchError query={accountQ} />
            <header className="pb-3 pt-1">
              <h2
                className={`text-[20px] font-semibold leading-tight ${READABLE}`}
              >
                {accountQ.data.name}
              </h2>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
                <Chip tone="muted">
                  {TYPE_LABEL[accountQ.data.type] ?? accountQ.data.type}
                </Chip>
                <span className="font-mono text-[12px]">
                  {accountQ.data.code}
                </span>
                {accountQ.data.is_system && <span>System-managed</span>}
              </p>
            </header>
            <p className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2">
              Metadata
            </p>
            <div className="overflow-hidden rounded-lg border border-line bg-surface">
              <KeyValue k="Code" v={accountQ.data.code} />
              <KeyValue k="Name" v={accountQ.data.name} />
              <KeyValue
                k="Type"
                v={TYPE_LABEL[accountQ.data.type] ?? accountQ.data.type}
              />
              <KeyValue
                k="Currency"
                v={accountQ.data.currency ?? 'Not currency-specific'}
              />
              <KeyValue
                k="System-managed"
                v={accountQ.data.is_system ? 'Yes' : 'No'}
              />
              {accountQ.data.parent_id !== null && (
                <KeyValue
                  k="Parent account id"
                  v={String(accountQ.data.parent_id)}
                />
              )}
            </div>
            <p className="mt-3 text-[12px] leading-relaxed text-ink-2">
              This is a row of the chart of accounts. Balances, turnover and the
              entries that used it are separate reports; accounts are not edited
              here.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

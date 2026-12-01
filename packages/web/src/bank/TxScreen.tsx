import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { amountWithCurrency } from '../lib/money';
import { useOrganization } from '../queries/settings';
import { createPrepayment, markBankFee, markPersonal } from '../api';
import type { AdvanceTaxInput } from '../api';
import type { BankTransaction } from '../api';
import {
  invalidateStatement,
  undoMatches,
  useAdvanceVatTreatments,
  useBankTransactions,
  useCategories,
  useMatchCandidates,
  useMatchProposals,
  useReconciliation,
  useStatementMatches,
  type CreateFromLineResult,
} from '../queries/bank';
import {
  errorMessage,
  usePendingOperation,
  useSessionTask,
} from '../lib/pendingOperation';
import {
  interruptedText,
  recordedAt,
  useReceipt,
  useRecordedFor,
  type ResultHandle,
  type ResultTone,
} from '../lib/resultLog';
import { useSheet } from '../lib/useSheet';
import { AmountText } from '../ui/AmountText';
import { Chip } from '../ui/Chip';
import { SkeletonRows } from '../ui/Feedback';
import { toastErr, toastOk, toastUndo } from '../ui/toast';
import { ScreenHeader } from '../shell/Headers';
import { useCompletionNavigation } from '../lib/returnNavigation';
import { formatTxDate, txTitle } from './format';
import { LoadError } from './LoadError';
import { lineLinks, lineSubject, undoIncomplete } from './lineResults';
import { useBankExpense } from './bankExpense';
import { routeTxState } from './txState';
import { TxCandidates } from './TxCandidates';
import { TxCreateExpense } from './TxCreateExpense';
import {
  IncomingOpen,
  OrRow,
  OtherSheet,
  PersonalSheet,
  PrepaymentSheet,
} from './TxDispositions';
import { TxMatched } from './TxMatched';
import { READABLE } from '../ui/List';
import { useScreenEntry } from '../lib/screenEntry';

/** Exhaustiveness guard for the `TxState` switch below — a compile error at
 *  the `default` case is the point: adding a TxState kind without handling
 *  it here must fail `tsc`, not silently render nothing. */
function assertNever(x: never): never {
  throw new Error(`Unreachable TxState: ${JSON.stringify(x)}`);
}

const DISPOSED_TITLE: Record<string, string> = {
  personal: 'Recorded as personal',
  prepayment: 'Recorded as prepayment',
  bank_fee: 'Recorded as bank fee',
  dividend: 'Recorded as dividend',
};

/** /bank/statements/:id/tx/:txId — the 90%-of-time screen. It reads the
 *  line's context and opens on the right action (routing matrix, Task 8). */
/** Keyed by the line it shows: /tx/1 → /tx/2 (Back/forward, after the
 *  unsaved-changes guard allowed it) remounts, so no inline form draft,
 *  open sheet or `createDone` flag of line 1 carries over to line 2. */
export function TxScreen() {
  const params = useParams();
  return (
    <TxScreenFor
      key={`${params.id}-${params.txId}`}
      statementId={Number(params.id)}
      txId={Number(params.txId)}
    />
  );
}

function TxScreenFor({
  statementId,
  txId,
}: {
  statementId: number;
  txId: number;
}) {
  const { returnTo } = useCompletionNavigation();
  const qc = useQueryClient();
  const [searchParams] = useSearchParams();
  // Carry the statement's segment filter (`?seg=all`) across the round trip
  // to this screen and back — dropping it silently resets the operator's
  // "All" view to "Unmatched" on every tap into a line.
  const seg = searchParams.get('seg');
  // Links of a repeated record that lead somewhere else than here.
  const elsewhere = (to: string) =>
    to !== `/bank/statements/${statementId}` &&
    to !== `/bank/statements/${statementId}/tx/${txId}`;
  const statementPath = `/bank/statements/${statementId}${seg === 'all' ? '?seg=all' : ''}`;

  const txQ = useBankTransactions(statementId);
  const reconQ = useReconciliation(statementId);
  const matchesQ = useStatementMatches(statementId);
  const proposalsQ = useMatchProposals(statementId);
  const categoriesQ = useCategories();
  useScreenEntry(!txQ.isPending);

  const tx = txQ.data?.find((t) => t.id === txId);
  // The treatments this jurisdiction allows for a receipt on THIS date — the
  // rate in force is part of the answer, so the date matters (issue #213).
  const vatTreatmentsQ = useAdvanceVatTreatments(
    tx && tx.amount > 0 ? tx.transaction_date : undefined,
  );
  const candQ = useMatchCandidates(
    statementId,
    txId,
    tx !== undefined && tx.status === 'open',
  );

  const state = routeTxState({
    tx,
    matches: matchesQ.data,
    candidates: candQ.data,
  });
  const recon = reconQ.data?.find((r) => r.bankTransactionId === txId);
  const unmatchedCount = useMemo(() => {
    const byTx = new Map(
      (reconQ.data ?? []).map((r) => [r.bankTransactionId, r.reconStatus]),
    );
    return (txQ.data ?? []).filter(
      (t) => t.status === 'open' && byTx.get(t.id) !== 'matched',
    ).length;
  }, [txQ.data, reconQ.data]);

  const [otherOpen, setOtherOpen] = useState(false);
  const [personalOpen, setPersonalOpen] = useState(false);
  const prepay = useSheet();
  const op = usePendingOperation('Bank line');
  const sessionTask = useSessionTask();
  const busy = op.pending;
  // The bank-fee chain's confirmed progress, finished result, receipt and
  // refresh live in the module (ADR-0040); choosing "Bank fee" again
  // resumes, never creating a second expense. This instance keeps the
  // TxScreen lifetime (the ordinary form has its own for its form lifetime).
  const { run: runBankExpense } = useBankExpense({ statementId, tx, op });
  // The organisation's EFFECTIVE base currency: every match amount on this
  // screen is BASE cents (reconciliation API), never the bank line's own
  // currency. Null is honest — never defaulted to EUR.
  const orgQ = useOrganization();
  const baseCurrency =
    orgQ.data?.effective_base_currency ?? orgQ.data?.base_currency ?? null;
  // A successful explicit null is different from an unread organization or a
  // PUT response that has not yet been enriched with the inherited currency.
  const baseCurrencyReady =
    orgQ.isSuccess &&
    (orgQ.data.effective_base_currency !== undefined ||
      orgQ.data.base_currency != null);

  const recorded = useRecordedFor(lineSubject(statementId, txId));
  // Only a record from BEFORE this screen opened (a reload, a return) is
  // repeated here — this screen's own failures show their own notice.
  const [openedAt] = useState(() => Date.now());
  const earlier =
    recorded !== null &&
    recorded.at < openedAt &&
    (recorded.interrupted === true || recorded.tone !== 'ok')
      ? recorded
      : null;
  // Single-request line actions: a retry supersedes its failed receipt.
  const writeReceipt = useReceipt();
  const simpleRecord = (
    action: string,
    outcome: string,
    tone: ResultTone = 'ok',
    live?: () => boolean,
  ) => {
    if (tx === undefined) return;
    writeReceipt(
      `line:${action}`,
      {
        action,
        // The source line's own currency, never the base one.
        title: `${txTitle(tx)} · ${amountWithCurrency(tx.amount, tx.currency)}`,
        subject: lineSubject(statementId, txId),
        outcome,
        tone,
        links: lineLinks(statementId, txId),
      },
      live,
    );
  };
  const notConfirmed = (what: string, e: unknown) =>
    `${what} was not confirmed (${errorMessage(e)}). Open the line for its current state before trying again.`;
  // Belt to the line operation's own duplicate lock (issue #251 — held
  // until onCreateDone returns): once a create has succeeded, the create
  // form is gone for good on this line, whatever the refetch routes to
  // next, so its posted, undeletable expense can never be posted twice.
  const [createDone, setCreateDone] = useState(false);

  const preselect = useMemo(
    () =>
      (proposalsQ.data ?? [])
        .filter((p) => p.bankTransactionId === txId && p.confidence === 'high')
        .map((p) => p.voucherId),
    [proposalsQ.data, txId],
  );
  const feeCategory = (categoriesQ.data ?? []).find(
    (c) => c.key === 'bank fee',
  );

  // Every operation on this line — including the conditional children's
  // (TxCreateExpense, TxCandidates get `op`) — belongs to THIS component:
  // it stays mounted while the awaited statement refresh re-routes the
  // line and unmounts a child, so a genuine success is never dropped as
  // stale, and one line runs one operation at a time. The leave itself is
  // the synchronous continuation.
  // Issue #252: back to the statement entry this line was opened from (a
  // copy of it replaces the finished line), else the statement by replace.
  const leaveToStatement = () =>
    returnTo({
      fallback: statementPath,
      acceptOrigin: (p) => p === `/bank/statements/${statementId}`,
    });

  const onMatched = (
    matchIds: number[],
    totalCents: number,
    record: ResultHandle | null,
    /** The base currency CAPTURED when the booking started (frozen labels). */
    base: string | null,
  ) => {
    const total = amountWithCurrency(totalCents, base);
    // Undo belongs to the session that booked the matches.
    const undo = sessionTask();
    let removed = 0;
    leaveToStatement();
    toastUndo(`Matched · ${total}`, () =>
      undo(
        (stage) =>
          undoMatches(statementId, matchIds, stage, (n) => {
            removed = n;
            if (n < matchIds.length)
              record?.update({
                action: 'Match · undoing',
                outcome: `Undo in progress: ${n} of ${matchIds.length} matches removed so far.`,
                tone: 'running',
              });
          }).then(() => {
            stage();
            // The booking's record now says what is true (#259).
            record?.update({
              action: 'Match · undone',
              outcome: `Match undone (${total}) — the line is unmatched again.`,
              tone: 'ok',
            });
            return invalidateStatement(qc, statementId);
          }),
        {
          onSuccess: () => undefined,
          onError: (e) => {
            toastErr(e instanceof Error ? e.message : String(e));
            // The receipt must not keep saying "booked" (#259).
            record?.update({
              action: 'Match · undo incomplete',
              outcome: undoIncomplete(removed, matchIds.length, e),
              tone: 'partial',
            });
            void invalidateStatement(qc, statementId);
          },
        },
      ),
    );
  };

  const onCreateDone = (r: CreateFromLineResult) => {
    setCreateDone(true);
    if (r.outcome === 'matched') {
      // The expense is POSTED — deleting it is not legal, so no Undo lie.
      // The created expense carries the SOURCE line's currency.
      toastOk(
        `Expense created & matched · ${amountWithCurrency(tx?.amount ?? 0, tx?.currency ?? null)}`,
      );
    } else {
      toastOk(
        `Expense created — held for approval: ${r.reason}. Match it after approval.`,
      );
    }
    leaveToStatement();
  };

  const onConversionFee = () => {
    let accepted = false;
    op.run(
      async (ctx) => {
        await markBankFee(txId);
        accepted = true;
        ctx.check();
        simpleRecord(
          'Bank fee',
          `Booked evidenced conversion fee · ${amountWithCurrency(tx?.conversion_fee ?? 0, tx?.currency ?? null)}`,
          'ok',
          ctx.live,
        );
        await invalidateStatement(qc, statementId);
      },
      {
        onSuccess: () => {
          toastOk('Conversion fee booked as a bank fee');
          setOtherOpen(false);
          leaveToStatement();
        },
        onError: (e) => {
          const message = e instanceof Error ? e.message : String(e);
          toastErr(message);
          if (!accepted)
            simpleRecord(
              'Bank fee',
              notConfirmed('Booking the conversion fee', e),
              'error',
            );
          setOtherOpen(false);
          void invalidateStatement(qc, statementId);
        },
      },
    );
  };

  const onPersonal = () => {
    let accepted = false;
    op.run(
      async (ctx) => {
        await markPersonal(txId);
        accepted = true;
        ctx.check();
        simpleRecord('Personal', 'Recorded as personal', 'ok', ctx.live);
        await invalidateStatement(qc, statementId);
      },
      {
        onSuccess: () => {
          toastOk('Recorded as personal');
          setPersonalOpen(false);
          leaveToStatement();
        },
        onError: (e) => {
          toastErr(e instanceof Error ? e.message : String(e));
          if (!accepted)
            simpleRecord(
              'Personal',
              notConfirmed('Recording as personal', e),
              'error',
            );
          setPersonalOpen(false);
          void invalidateStatement(qc, statementId);
        },
      },
    );
  };

  const onPrepayment = (
    tax: AdvanceTaxInput | undefined,
    release: () => void,
  ) => {
    // Say what actually happened. Only money RECEIVED can be held: a
    // supplier advance declares no output VAT, so it is usable as it always
    // was (issue #213).
    const incoming = (tx?.amount ?? 0) > 0;
    const receipt = !incoming
      ? 'Recorded as prepayment'
      : tax === undefined || tax.tax_treatment === 'unresolved'
        ? 'Recorded — held until its tax treatment is set'
        : tax.tax_treatment === 'taxable_supply'
          ? 'Recorded as a taxable advance — VAT declared on the payment date'
          : 'Recorded as a deposit';
    let accepted = false;
    op.run(
      async (ctx) => {
        await createPrepayment(txId, tax);
        accepted = true;
        ctx.check();
        simpleRecord('Prepayment', receipt, 'ok', ctx.live);
        await invalidateStatement(qc, statementId);
      },
      {
        onSuccess: () => {
          toastOk(receipt);
          release();
          prepay.close();
          leaveToStatement();
        },
        onError: (e) => {
          // Keep the sheet and what was typed: a failed record is retryable.
          toastErr(e instanceof Error ? e.message : String(e));
          if (!accepted)
            simpleRecord(
              'Prepayment',
              notConfirmed('Recording the prepayment', e),
              'error',
            );
          void invalidateStatement(qc, statementId);
        },
      },
    );
  };

  const onFee = () => {
    if (!tx) return;
    // A converted settlement line that carries an EXPLICITLY EVIDENCED
    // conversion fee books the FEE ALONE (issue #403): the purchase principal
    // was already valued and reconciled separately, and the fee disposition
    // books the bank's own stated fee as its own cost — never the whole
    // mixed debit, never a derived residual. Lines without evidenced fee
    // keep the whole-line bank-fee expense flow.
    if (tx.source_currency != null && tx.conversion_fee != null) {
      onConversionFee();
      return;
    }
    if (!feeCategory) return;
    const input = {
      statementId,
      bankTransactionId: txId,
      category: feeCategory.key,
      grossCents: Math.abs(tx.amount),
      vatCents: 0, // Explicitly confirmed document VAT in OtherSheet.
      currency: tx.currency,
      taxPointDate: tx.transaction_date,
      supplierId: null,
    };
    const amount = tx.amount;
    runBankExpense({
      input,
      kind: 'bank-fee',
      onSuccess: (r) => {
        setOtherOpen(false);
        if (r.outcome === 'matched') {
          toastOk(
            `Bank fee recorded · ${amountWithCurrency(amount, tx.currency)}`,
          );
        } else {
          toastOk(`Bank fee held for approval: ${r.reason}`);
        }
        leaveToStatement();
      },
      onError: ({ error: e, progress: p }) => {
        // The chain can land its first stages then fail: say what is
        // already on the books. The module records the partial outcome and
        // refetches the line (fee refreshes on every handled error, Q10).
        const message = e instanceof Error ? e.message : String(e);
        toastErr(
          p.expenseId === null
            ? message
            : p.stagedMatchIds !== null
              ? `Bank-fee expense #${p.expenseId} is posted and its match is staged but not approved (${message}) — confirm it on the statement.`
              : `Bank-fee expense #${p.expenseId} is already ${p.posted === null ? 'created' : 'posted'} (${message}) — choosing Bank fee again finishes it, without a second expense.`,
        );
      },
    });
  };

  const title =
    state.kind === 'matched'
      ? 'Matched'
      : state.kind === 'disposed'
        ? (DISPOSED_TITLE[state.status] ?? state.status)
        : `${unmatchedCount} unmatched`;

  const showOr = state.kind === 'candidates' || state.kind === 'create';

  // An errored query skeletons forever if unhandled: the state machine
  // never advances past `loading` once its inputs are undefined-forever.
  // candQ only matters once the tx is known to be open (it's gated the
  // same way in the useMatchCandidates(enabled) call above).
  const failingQuery = txQ.isError
    ? txQ
    : matchesQ.isError
      ? matchesQ
      : tx?.status === 'open' && candQ.isError
        ? candQ
        : null;

  /** The state-dependent body — a switch over `TxState` so adding a kind
   *  without handling it here is a compile error, not a silent no-op. */
  const renderState = (tx: BankTransaction): ReactNode => {
    if (
      (state.kind === 'candidates' || state.kind === 'matched') &&
      !baseCurrencyReady
    ) {
      return orgQ.isPending || orgQ.isFetching ? (
        <p role="status" className="px-4 py-3 text-sm text-ink-2">
          Loading base currency…
        </p>
      ) : (
        <LoadError
          message="Base currency unavailable"
          onRetry={() => void orgQ.refetch()}
        />
      );
    }
    switch (state.kind) {
      case 'loading':
        return <SkeletonRows count={3} />;
      case 'disposed':
        return (
          <div className="mx-3.5 mb-3 rounded-2xl bg-surface px-3.5 py-3 text-center text-[13px] text-ink-2">
            This line is settled as a disposition. No further action is
            available here.
          </div>
        );
      case 'matched':
        return (
          <TxMatched
            statementId={statementId}
            active={state.active}
            staged={state.staged}
            recon={recon}
            baseCurrency={baseCurrency}
            onChanged={() => void invalidateStatement(qc, statementId)}
          />
        );
      case 'candidates':
        return (
          <TxCandidates
            statementId={statementId}
            tx={tx}
            result={state.result}
            preselectVoucherIds={preselect}
            baseCurrency={baseCurrency}
            op={op}
            onMatched={onMatched}
          />
        );
      case 'create':
        return createDone ? (
          <SkeletonRows count={2} />
        ) : (
          <TxCreateExpense
            statementId={statementId}
            tx={tx}
            op={op}
            onDone={onCreateDone}
          />
        );
      case 'incoming-open':
        return <IncomingOpen tx={tx} onPrepayment={() => prepay.open()} />;
      default:
        return assertNever(state);
    }
  };

  return (
    <div className="mx-auto max-w-4xl pb-8">
      <ScreenHeader
        title={title}
        heading={tx !== undefined ? `Bank line ${txTitle(tx)}` : 'Bank line'}
        backTo={statementPath}
      />
      {failingQuery ? (
        <LoadError
          message={
            failingQuery.error instanceof Error
              ? failingQuery.error.message
              : 'Failed to load this line'
          }
          onRetry={() => void failingQuery.refetch()}
        />
      ) : tx === undefined ? (
        txQ.isSuccess ? (
          <div className="mx-3.5 mb-3 rounded-2xl bg-surface px-3.5 py-3 text-center text-[13px] text-ink-2">
            Line not found
            <div className="mt-2">
              <Link to={statementPath} className="font-semibold text-accent">
                Back to statement
              </Link>
            </div>
          </div>
        ) : (
          <SkeletonRows count={3} />
        )
      ) : (
        <>
          {/* A compact accountant summary: the amount is a fact from the
              bank — not tappable, not a field — with its line identity
              beside it. */}
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-4 pb-3 pt-2 sm:px-5">
            <div className="min-w-0">
              <p className={`text-[13.5px] font-semibold ${READABLE}`}>
                {txTitle(tx)}
              </p>
              <p className="text-[12px] text-ink-2">
                {formatTxDate(tx.transaction_date)}
              </p>
              {state.kind === 'matched' && (
                <div className="mt-1.5">
                  <Chip tone="ok">matched ✓</Chip>
                </div>
              )}
            </div>
            <AmountText
              cents={tx.amount}
              currency={tx.currency}
              showSign
              className="block max-w-full text-[24px] leading-tight"
            />
          </div>

          {earlier !== null && (
            <div
              role="status"
              className="mx-3.5 mb-3 rounded-[13px] bg-warn-bg px-3.5 py-2.5 text-[12px] leading-[1.45] text-warn [overflow-wrap:anywhere]"
            >
              <b className="mb-0.5 block text-[10.5px] uppercase tracking-wide">
                Recorded earlier in this session · {recordedAt(earlier.at)}
              </b>
              {earlier.interrupted
                ? interruptedText(earlier.outcome)
                : earlier.outcome}{' '}
              This is what was recorded then — the line below shows its current
              state.
              {earlier.links.some((l) => elsewhere(l.to)) && (
                <span className="mt-1 flex flex-wrap gap-x-3">
                  {earlier.links
                    .filter((l) => elsewhere(l.to))
                    .map((l) => (
                      <Link
                        key={l.to}
                        to={l.to}
                        className="font-semibold underline"
                      >
                        {l.label}
                      </Link>
                    ))}
                </span>
              )}
            </div>
          )}

          {renderState(tx)}

          {showOr && !createDone && (
            <OrRow onClick={() => setOtherOpen(true)} />
          )}

          <OtherSheet
            open={otherOpen}
            onOpenChange={setOtherOpen}
            tx={tx}
            hasMatches={state.kind === 'matched'}
            // The Bank fee action is available for the whole-line flow
            // (needs a fee category) OR an evidenced conversion fee
            // (issue #403 — books the bank's own stated fee alone, offered
            // whether or not the line's principal is already matched).
            feeAvailable={
              feeCategory !== undefined ||
              (tx?.source_currency != null && tx.conversion_fee != null)
            }
            busy={busy}
            onPersonal={() => {
              setOtherOpen(false);
              setPersonalOpen(true);
            }}
            onFee={onFee}
            onPrepayment={() => {
              setOtherOpen(false);
              prepay.open();
            }}
          />
          <PersonalSheet
            open={personalOpen}
            onOpenChange={setPersonalOpen}
            tx={tx}
            busy={busy}
            onConfirm={onPersonal}
          />
          {prepay.epoch > 0 && (
            <PrepaymentSheet
              key={prepay.epoch}
              open={prepay.isOpen}
              onOpenChange={(o) => !o && prepay.close()}
              tx={tx}
              busy={busy}
              vatTreatments={vatTreatmentsQ.data ?? []}
              onConfirm={onPrepayment}
            />
          )}
        </>
      )}
    </div>
  );
}

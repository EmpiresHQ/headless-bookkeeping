import { useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, FileText, Paperclip } from 'lucide-react';
import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  deleteExpense,
  fmtCents,
  postExpense,
  type ExpenseDetail,
} from '../api';
import { absoluteDate, absoluteDateFromIso } from '../inbox/format';
import { currencyMark, signedMoney } from '../lib/money';
import { usePendingOperation } from '../lib/pendingOperation';
import { useSheet } from '../lib/useSheet';
import { useCompletionNavigation } from '../lib/returnNavigation';
import {
  entityName,
  invalidateBooks,
  useDocumentsArchive,
  useExpenseFacts,
  useRejectedReason,
} from '../queries/books';
import { useEntities, useExpenses } from '../queries/shared';
import { PeriodOriginNotice, usePeriodOrigin } from '../reports/PeriodOrigin';
import { ScreenHeader } from '../shell/Headers';
import { Chip } from '../ui/Chip';
import { AmountText } from '../ui/AmountText';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { SkeletonRows } from '../ui/Feedback';
import { KeyValue, ListRow } from '../ui/List';
import { LoadError, RefetchError } from '../ui/LoadError';
import { toastErr, toastOk } from '../ui/toast';
import { statusChip } from './chips';
import { CorrectSheet } from './CorrectSheet';
import { ExpenseEditSheet } from './EditDraftSheet';
import { TaxFactsSheet } from './TaxFactsSheet';
import { AttachDocumentSheet } from './AttachDocumentSheet';
import { PendingApproval } from './PendingApproval';
import { usePosting } from './posting';
import { useScreenEntry } from '../lib/screenEntry';
import { DocumentWorkspace } from '../documents/DocumentWorkspace';
import { DocumentEntries } from '../documents/DocumentEntries';

/** Honest history (Reality #2): built ONLY from exposed facts — created_at,
 *  the rejection log, and the reversed status. The correction's own date and
 *  reason are voucher-level and not retrievable (Appendix A gap 1). */
function History({
  detail,
  rejectedReason,
  rejectedAt,
}: {
  detail: ExpenseDetail;
  rejectedReason: string | null;
  rejectedAt: number | null;
}) {
  return (
    <>
      {detail.status === 'reversed' && (
        <ListRow
          title="Corrected"
          subtitle="The original entry was reversed and replaced; the figures above are the corrected ones"
        />
      )}
      {rejectedReason != null && (
        <ListRow
          title="Rejected — returned to draft"
          subtitle={
            rejectedAt != null
              ? `See the rejection notice above · ${absoluteDate(rejectedAt)}`
              : 'See the rejection notice above'
          }
        />
      )}
      <ListRow
        title={
          detail.document_id != null ? 'Created from a document' : 'Created'
        }
        subtitle={absoluteDate(detail.created_at)}
      />
    </>
  );
}

export function ExpenseScreen() {
  const { id: idParam } = useParams();
  const id = Number(idParam);
  const completion = useCompletionNavigation();
  const qc = useQueryClient();
  const detailQ = useExpenseFacts(id);
  const listQ = useExpenses();
  const entitiesQ = useEntities();
  const docsQ = useDocumentsArchive();
  const detail = detailQ.data;
  useScreenEntry(detail !== undefined || detailQ.isError);
  const rejectionQ = useRejectedReason(
    'expense',
    id,
    detail?.status === 'draft',
  );

  const [confirmDelete, setConfirmDelete] = useState(false);
  const correctSheet = useSheet();
  // Return target once a correction removed "Correct…" (issue #268).
  const correctedRef = useRef<HTMLParagraphElement>(null);
  const editSheet = useSheet();
  const taxSheet = useSheet();
  const attachSheet = useSheet();
  const op = usePendingOperation('Expense');
  const posting = usePosting(op);
  const busy = op.pending;
  // Opened from a period drill-down list (issue #261): say so, offer the
  // way back, and return there after a delete instead of global Books.
  const periodOrigin = usePeriodOrigin();
  const periodNotice = periodOrigin !== null && (
    <PeriodOriginNotice origin={periodOrigin} />
  );

  if (detailQ.isError && detailQ.data === undefined) {
    return (
      <div className="mx-auto max-w-3xl">
        <ScreenHeader title="Expense" heading="Expense" backTo="/documents" />
        {periodNotice}
        <LoadError
          message={
            detailQ.error instanceof Error
              ? detailQ.error.message
              : 'Failed to load the expense'
          }
          onRetry={() => void detailQ.refetch()}
        />
      </div>
    );
  }
  if (detail === undefined) {
    return (
      <div className="mx-auto max-w-3xl">
        <ScreenHeader title="Expense" heading="Expense" backTo="/documents" />
        <SkeletonRows count={4} />
      </div>
    );
  }

  const supplier = entityName(entitiesQ.data ?? [], detail.supplier_id);
  const claimant = entityName(entitiesQ.data ?? [], detail.claimant_id);
  const listRow = (listQ.data ?? []).find((e) => e.id === detail.id);
  const doc = (docsQ.data ?? []).find((d) => d.id === detail.document_id);
  const rejection = rejectionQ.data ?? null;

  const onSubmitForPosting = () => {
    const { id, gross_amount, currency } = detail;
    posting.submit({
      request: () => postExpense(id),
      refresh: () => invalidateBooks(qc),
      copy: {
        key: `post:${id}`,
        title: `Expense #${id}`,
        links: [{ label: `Expense #${id}`, to: `/books/expenses/${id}` }],
        amount: signedMoney(-gross_amount, currency),
      },
    });
  };

  const onDelete = () => {
    const { id } = detail;
    op.run(
      async (ctx) => {
        await deleteExpense(id);
        ctx.check();
        await invalidateBooks(qc);
      },
      {
        onSuccess: () => {
          toastOk('Draft expense deleted');
          setConfirmDelete(false);
          if (periodOrigin !== null) periodOrigin.returnTo();
          else
            completion.returnTo({
              fallback: '/documents',
              acceptOrigin: (path) =>
                path === '/documents' || path === '/books',
            });
        },
        onError: (e) => {
          // 409 carries the server's own explanation (non-draft).
          toastErr(e instanceof Error ? e.message : String(e));
          setConfirmDelete(false);
        },
      },
    );
  };

  return (
    <div className="mx-auto max-w-6xl pb-8">
      <ScreenHeader
        title="Expense"
        heading={`Expense #${detail.id}${supplier != null ? `, ${supplier}` : ''}`}
        backTo="/documents"
      />
      {periodNotice}
      <RefetchError query={detailQ} />
      {listQ.isError && (
        <LoadError
          message="Credit-note and bank status unavailable. The original document facts remain below."
          onRetry={() => void listQ.refetch()}
        />
      )}

      {detail.status === 'draft' && rejection != null && (
        <div className="mx-3.5 mb-3.5 rounded-2xl bg-warn-bg px-4 py-3">
          <p className="text-[13px] font-semibold text-warn">
            Rejected — {rejection.rejected_reason ?? 'no reason recorded'}
          </p>
          <p className="mt-0.5 text-[12px] text-ink-2">
            Fix what is wrong, then submit for posting again.
          </p>
        </div>
      )}

      {/* Keyed by business identity: moving to another document starts on
          Facts, never on the previous document's Source view. */}
      <DocumentWorkspace
        key={detail.id}
        title={
          supplier != null
            ? `${supplier} · ${detail.category}`
            : detail.category
        }
        status={
          listRow?.cancelled ? (
            <Chip tone="muted">Cancelled</Chip>
          ) : (
            statusChip(detail.status)
          )
        }
        amount={
          <AmountText
            cents={-(listRow?.effective_gross_amount ?? detail.gross_amount)}
            currency={detail.currency}
            className="text-[24px]"
          />
        }
        sourceDocumentId={detail.document_id}
        actions={
          <div className="space-y-2">
            {detail.status === 'draft' && (
              <>
                <Button
                  className="w-full"
                  busy={busy}
                  onClick={onSubmitForPosting}
                >
                  Submit for posting
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    className="flex-1"
                    disabled={busy}
                    onClick={() => editSheet.open()}
                  >
                    Edit draft…
                  </Button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDelete(true)}
                    className="min-h-11 px-2 text-[13px] font-semibold text-err underline-offset-2 hover:underline disabled:opacity-50"
                  >
                    Delete draft…
                  </button>
                </div>
              </>
            )}
            {(detail.status === 'draft' || detail.status === 'pending') && (
              <Button
                variant="secondary"
                className="w-full"
                disabled={busy}
                onClick={() => taxSheet.open()}
              >
                Tax facts…
              </Button>
            )}
            {detail.status === 'pending' && (
              <PendingApproval
                objectType="expense"
                objectId={detail.id}
                noun="expense"
                onReload={() => void detailQ.refetch()}
              />
            )}
            {detail.status === 'posted' && !listRow?.cancelled && (
              <>
                <Button
                  variant="secondary"
                  className="w-full"
                  disabled={!listQ.isSuccess || listRow === undefined}
                  onClick={() => correctSheet.open()}
                >
                  Correct…
                </Button>
                <p className="text-center text-[12.5px] text-ink-2">
                  A posted expense can’t be edited — change it with a
                  correction.
                </p>
              </>
            )}
            {detail.status === 'reversed' && (
              <p
                ref={correctedRef}
                tabIndex={-1}
                className="text-center text-[12.5px] text-ink-2"
              >
                Already corrected — a posted expense can be corrected only once.
                For further changes, ask your bookkeeper.
              </p>
            )}
          </div>
        }
        facts={
          <>
            {listRow?.effective_gross_amount != null &&
              listRow.effective_gross_amount !== detail.gross_amount && (
                <>
                  <KeyValue
                    k="Original gross"
                    v={`${fmtCents(detail.gross_amount)} ${currencyMark(detail.currency)}`}
                  />
                  <KeyValue
                    k="After credit notes"
                    v={`${fmtCents(listRow.effective_gross_amount)} ${currencyMark(detail.currency)}`}
                  />
                  <p className="px-4 py-2 text-xs text-ink-2">
                    The amount above includes credit notes. The document facts
                    below retain the original amounts.
                  </p>
                </>
              )}
            <KeyValue k="Category" v={detail.category} />
            {/* The recorded VAT AMOUNT in the document's currency. A rate
                inferred from gross/vat would be a browser tax calculation,
                not a country-plugin decision (ADR-0044). */}
            <KeyValue
              k="VAT"
              v={`${fmtCents(detail.vat_amount)} ${currencyMark(detail.currency)}`}
            />
            <KeyValue
              k="Tax point"
              v={absoluteDateFromIso(detail.tax_point_date)}
            />
            {supplier != null && <KeyValue k="Supplier" v={supplier} />}
            {claimant != null && <KeyValue k="Paid by" v={claimant} />}
            {detail.supplier_invoice_number != null && (
              <KeyValue k="Invoice no." v={detail.supplier_invoice_number} />
            )}
            {detail.ai_confidence != null && (
              <KeyValue k="AI confidence" v={detail.ai_confidence.toFixed(2)} />
            )}
            <KeyValue
              k="Bank"
              v={
                listQ.data === undefined ? (
                  '—'
                ) : listRow?.reconciled === true ? (
                  <span className="inline-flex items-center gap-1">
                    <BadgeCheck className="h-4 w-4 text-ok" aria-hidden />
                    Reconciled
                  </span>
                ) : (
                  'Not matched'
                )
              }
            />
          </>
        }
        entries={
          <DocumentEntries
            type="expense"
            objectId={detail.id}
            status={detail.status}
            // The saved facts a projection depends on. Any save (same id
            // included) changes this value and drops a shown projection.
            version={[
              detailQ.dataUpdatedAt,
              detail.status,
              detail.gross_amount,
              detail.vat_amount,
              detail.currency,
              detail.tax_point_date,
              detail.supplier_id,
              detail.category,
              detail.supplier_invoice_number,
              detail.claimant_id,
              detail.company_addressed_receipt ?? null,
              detail.service_place_rule ?? null,
              detail.place_of_supply_country ?? null,
              detail.eu_vat_facts ?? null,
            ]}
            voucherId={detail.voucher_id ?? null}
            busy={busy}
            counterpartyId={detail.supplier_id}
            onOpenTaxFacts={
              detail.status === 'draft' || detail.status === 'pending'
                ? () => taxSheet.open()
                : undefined
            }
            onEditFacts={
              detail.status === 'draft' || detail.status === 'pending'
                ? () => editSheet.open()
                : undefined
            }
            factsActionLabel="Edit draft facts"
            onStale={() => void detailQ.refetch()}
          />
        }
        documentRows={
          detail.document_id != null ? (
            <ListRow
              to={`/books/documents/${detail.document_id}`}
              leading={<FileText className="h-4 w-4 text-ink-3" aria-hidden />}
              title={doc?.filename ?? 'Source document'}
              subtitle="Open the document detail"
            />
          ) : (
            <ListRow
              leading={<Paperclip className="h-4 w-4 text-ink-3" aria-hidden />}
              title="Attach receipt…"
              subtitle="No source document yet — upload it or pick one from Documents"
              onClick={() => attachSheet.open()}
            />
          )
        }
        history={
          <History
            detail={detail}
            rejectedReason={
              detail.status === 'draft'
                ? (rejection?.rejected_reason ?? null)
                : null
            }
            rejectedAt={
              detail.status === 'draft'
                ? (rejection?.resolved_at ?? null)
                : null
            }
          />
        }
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this draft expense?"
        body="The draft is removed permanently. Posted expenses can never be deleted — only corrected."
        confirmLabel="Delete"
        destructive
        busy={busy}
        onConfirm={onDelete}
      />

      {/* Mount is reachable independent of `detail.status`: a successful
       *  financial correction flips status posted→reversed via the
       *  invalidate-then-refetch inside CorrectSheet's own submit() BEFORE
       *  it calls onOpenChange(false) — gating the mount on `status ===
       *  'posted'` would unmount the still-closing sheet mid-transition
       *  (aria-hidden race + killed exit animation). The TRIGGER above
       *  stays gated on status; only the mount moved to the sheet's own
       *  open/close lifecycle (epoch keeps state fresh per open, P07 T7
       *  discipline). */}
      {/* Same keep-mounted lifecycle as CorrectSheet: a save refetches the
       *  object while the sheet closes; the epoch key gives every open a
       *  fresh form prefilled from the current facts. */}
      {taxSheet.epoch > 0 && (
        <TaxFactsSheet
          key={`tax-${detail.id}-${taxSheet.epoch}`}
          detail={detail}
          open={taxSheet.isOpen}
          onOpenChange={(open) => !open && taxSheet.close()}
        />
      )}
      {editSheet.epoch > 0 && (
        <ExpenseEditSheet
          key={`edit-${detail.id}-${editSheet.epoch}`}
          open={editSheet.isOpen}
          onOpenChange={(o) => !o && editSheet.close()}
          detail={detail}
          onSaved={() => void detailQ.refetch()}
        />
      )}

      {/* Same keep-mounted lifecycle: a successful attach refetches the
       *  expense (its Document group flips to the linked file) while the
       *  sheet closes. */}
      {attachSheet.epoch > 0 && (
        <AttachDocumentSheet
          key={`attach-${detail.id}-${attachSheet.epoch}`}
          open={attachSheet.isOpen}
          onOpenChange={(o) => !o && attachSheet.close()}
          detail={detail}
        />
      )}

      {correctSheet.epoch > 0 && (
        <CorrectSheet
          currency={detail.currency}
          key={`${detail.id}-${correctSheet.epoch}`}
          open={correctSheet.isOpen}
          onOpenChange={(o) => !o && correctSheet.close()}
          objectType="expense"
          objectId={detail.id}
          grossCents={detail.gross_amount}
          vatCents={detail.vat_amount}
          category={detail.category}
          returnFocusFallback={correctedRef}
          onDone={() => void detailQ.refetch()}
        />
      )}
    </div>
  );
}

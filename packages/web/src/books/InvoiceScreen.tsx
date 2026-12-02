import { useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, FileText } from 'lucide-react';
import { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { deleteInvoice, fmtCents, postInvoice } from '../api';
import { absoluteDate, absoluteDateFromIso } from '../inbox/format';
import { currencyMark, signedMoney } from '../lib/money';
import { usePendingOperation } from '../lib/pendingOperation';
import { useSheet } from '../lib/useSheet';
import { useCompletionNavigation } from '../lib/returnNavigation';
import {
  entityName,
  invalidateBooks,
  useRejectedReason,
} from '../queries/books';
import { useEntities, useInvoices } from '../queries/shared';
import { PeriodOriginNotice, usePeriodOrigin } from '../reports/PeriodOrigin';
import { ScreenHeader } from '../shell/Headers';
import { AmountText } from '../ui/AmountText';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { EmptyState, SkeletonRows } from '../ui/Feedback';
import { LinkButton } from '../ui/LinkButton';
import { KeyValue, ListRow } from '../ui/List';
import { LoadError, RefetchError } from '../ui/LoadError';
import { toastErr, toastOk } from '../ui/toast';
import { statusChip } from './chips';
import { CorrectSheet } from './CorrectSheet';
import { InvoiceEditSheet } from './EditDraftSheet';
import { PendingApproval } from './PendingApproval';
import { usePosting } from './posting';
import { useScreenEntry } from '../lib/screenEntry';
import { DocumentWorkspace } from '../documents/DocumentWorkspace';
import { DocumentEntries } from '../documents/DocumentEntries';

/** /books/invoices/:id — facts come from the LIST row (no single-invoice
 *  endpoint exists, Reality #13; the row is cache-shared with the segment).
 *
 *  History rejected-row subtitle deliberately says "See the rejection
 *  notice above" rather than repeating the reason text — the banner above
 *  already renders `Rejected — {reason}` and duplicating the verbatim
 *  reason string here made findByText(/reason/) ambiguous (multiple
 *  matches). Same fix Task 5's ExpenseScreen applied for the identical bug. */
export function InvoiceScreen() {
  const { id: idParam } = useParams();
  const id = Number(idParam);
  const completion = useCompletionNavigation();
  const qc = useQueryClient();
  const invoicesQ = useInvoices();
  const entitiesQ = useEntities();
  const inv = (invoicesQ.data ?? []).find((i) => i.id === id);
  const rejectionQ = useRejectedReason(
    'sales_invoice',
    id,
    inv?.status === 'draft',
  );

  const correctSheet = useSheet();
  // Return target once a correction removed "Correct…" (issue #268).
  const correctedRef = useRef<HTMLParagraphElement>(null);
  const editSheet = useSheet();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const op = usePendingOperation('Invoice');
  const posting = usePosting(op);
  const busy = op.pending;
  useScreenEntry(!invoicesQ.isPending);
  // Opened from a period drill-down list (issue #261): say so, offer the
  // way back, and return there after a delete instead of global Books.
  const periodOrigin = usePeriodOrigin();
  const periodNotice = periodOrigin !== null && (
    <PeriodOriginNotice origin={periodOrigin} />
  );

  if (invoicesQ.isError && invoicesQ.data === undefined) {
    return (
      <div className="mx-auto max-w-3xl">
        <ScreenHeader
          title="Invoice"
          heading="Invoice"
          backTo="/documents?type=sales"
        />
        {periodNotice}
        <LoadError
          message={
            invoicesQ.error instanceof Error
              ? invoicesQ.error.message
              : 'Failed to load invoices'
          }
          onRetry={() => void invoicesQ.refetch()}
        />
      </div>
    );
  }
  if (invoicesQ.isPending) {
    return (
      <div className="mx-auto max-w-3xl">
        <ScreenHeader
          title="Invoice"
          heading="Invoice"
          backTo="/documents?type=sales"
        />
        <SkeletonRows count={4} />
      </div>
    );
  }
  if (inv === undefined) {
    return (
      <div className="mx-auto max-w-3xl">
        <ScreenHeader
          title="Invoice"
          heading="Invoice"
          backTo="/documents?type=sales"
        />
        {periodNotice}
        <EmptyState
          icon="🤷"
          title="This invoice is not in the books"
          hint="It may have been deleted."
        />
      </div>
    );
  }

  const customer = entityName(entitiesQ.data ?? [], inv.customer_id);
  // Evidence vs. the customer-facing rendition (ADR-0043): the pane shows
  // the CURRENT customer-facing PDF (falling back to the original), while
  // the immutable original evidence keeps its own link below when it is a
  // different file. Same id → one file, one row.
  const originalDocumentId = inv.document_id;
  const sourceDocumentId = inv.current_document_id ?? inv.document_id;
  const currentDocumentId = sourceDocumentId;
  const rejection = rejectionQ.data ?? null;

  const onSubmitForPosting = () => {
    const { id, gross_amount } = inv;
    posting.submit({
      request: () => postInvoice(id),
      refresh: () => invalidateBooks(qc),
      copy: {
        key: `post:${id}`,
        title: `Invoice ${inv.invoice_number}`,
        links: [
          {
            label: `Invoice ${inv.invoice_number}`,
            to: `/books/invoices/${id}`,
          },
        ],
        amount: signedMoney(gross_amount, inv.currency),
      },
    });
  };

  const onDelete = () => {
    const { id } = inv;
    op.run(
      async (ctx) => {
        await deleteInvoice(id);
        ctx.check();
        await invalidateBooks(qc);
      },
      {
        onSuccess: () => {
          toastOk('Draft invoice deleted');
          setConfirmDelete(false);
          if (periodOrigin !== null) periodOrigin.returnTo();
          else
            completion.returnTo({
              fallback: '/documents?type=sales',
              acceptOrigin: (path) =>
                path === '/documents' || path === '/books',
            });
        },
        onError: (e) => {
          toastErr(e instanceof Error ? e.message : String(e));
          setConfirmDelete(false);
        },
      },
    );
  };

  return (
    <div className="mx-auto max-w-6xl pb-8">
      <ScreenHeader
        title="Invoice"
        heading={`Invoice ${inv.invoice_number}`}
        backTo="/documents?type=sales"
      />
      {periodNotice}
      <RefetchError query={invoicesQ} />

      {inv.status === 'draft' && rejection != null && (
        <div className="mx-3.5 mb-3.5 rounded-2xl bg-warn-bg px-4 py-3">
          <p className="text-[13px] font-semibold text-warn">
            Rejected — {rejection.rejected_reason ?? 'no reason recorded'}
          </p>
          <p className="mt-0.5 text-[12px] text-ink-2">
            Fix what is wrong, then submit for posting again.
          </p>
        </div>
      )}

      {/* Keyed by business identity: moving to another invoice starts on
          Facts, never on the previous document's Source view. */}
      <DocumentWorkspace
        key={inv.id}
        title={
          customer != null
            ? `${customer} · ${inv.invoice_number}`
            : inv.invoice_number
        }
        status={statusChip(inv.status)}
        amount={
          <AmountText
            cents={inv.gross_amount}
            currency={inv.currency}
            showSign
            className="text-[24px]"
          />
        }
        sourceDocumentId={sourceDocumentId}
        sourceLabel="Current invoice PDF"
        actions={
          <div className="space-y-2">
            {inv.status === 'draft' && (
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
            {inv.status === 'pending' && (
              <PendingApproval
                objectType="sales_invoice"
                objectId={inv.id}
                noun="invoice"
                onReload={() => void invoicesQ.refetch()}
              />
            )}
            {inv.status === 'posted' && (
              <>
                <Button
                  variant="secondary"
                  className="w-full"
                  onClick={() => correctSheet.open()}
                >
                  Correct…
                </Button>
                <LinkButton
                  to={`/books/credit-notes/new?type=sales_invoice&id=${inv.id}`}
                  variant="secondary"
                  className="w-full"
                >
                  Issue credit note…
                </LinkButton>
                <p className="text-center text-[12.5px] text-ink-2">
                  A posted invoice can’t be edited — change it with a correction
                  or a credit note.
                </p>
              </>
            )}
            {inv.status === 'reversed' && (
              <p
                ref={correctedRef}
                tabIndex={-1}
                className="text-center text-[12.5px] text-ink-2"
              >
                Already corrected — a posted invoice can be corrected only once.
              </p>
            )}
          </div>
        }
        facts={
          <>
            <KeyValue k="Invoice no." v={inv.invoice_number} />
            {/* The recorded VAT AMOUNT in the document's currency. A rate
                inferred from gross/vat would be a browser tax calculation,
                not a country-plugin decision (ADR-0044). */}
            <KeyValue
              k="VAT"
              v={`${fmtCents(inv.vat_amount)} ${currencyMark(inv.currency)}`}
            />
            <KeyValue
              k="Tax point"
              v={absoluteDateFromIso(inv.tax_point_date)}
            />
            {inv.due_date != null && (
              <KeyValue k="Due" v={absoluteDateFromIso(inv.due_date)} />
            )}
            {customer != null && <KeyValue k="Customer" v={customer} />}
            {inv.sent_at != null && (
              <KeyValue k="Sent" v={absoluteDate(inv.sent_at)} />
            )}
            <KeyValue
              k="Bank"
              v={
                inv.reconciled ? (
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
            type="sales_invoice"
            objectId={inv.id}
            status={inv.status}
            // The saved facts a projection depends on; any save (same id
            // included) changes this and drops a shown projection.
            version={[
              invoicesQ.dataUpdatedAt,
              inv.status,
              inv.gross_amount,
              inv.vat_amount,
              inv.currency,
              inv.tax_point_date,
              inv.customer_id,
              inv.invoice_number,
              inv.supply_type ?? null,
              inv.service_place_rule ?? null,
            ]}
            voucherId={inv.voucher_id ?? null}
            busy={busy}
            counterpartyId={inv.customer_id}
            onEditFacts={
              inv.status === 'draft' || inv.status === 'pending'
                ? () => editSheet.open()
                : undefined
            }
            factsActionLabel="Edit draft facts"
            onStale={() => void invoicesQ.refetch()}
          />
        }
        documentRows={
          currentDocumentId == null && originalDocumentId == null ? null : (
            <>
              {originalDocumentId != null &&
                originalDocumentId !== currentDocumentId && (
                  <ListRow
                    to={`/books/documents/${originalDocumentId}`}
                    leading={
                      <FileText className="h-4 w-4 text-ink-3" aria-hidden />
                    }
                    title="Original source document"
                    subtitle="The stored evidence this invoice was created from"
                  />
                )}
              {currentDocumentId != null && (
                <ListRow
                  to={`/books/documents/${currentDocumentId}`}
                  leading={
                    <FileText className="h-4 w-4 text-ink-3" aria-hidden />
                  }
                  title="Current invoice PDF"
                  subtitle="Open the current customer-facing document"
                />
              )}
            </>
          )
        }
        history={
          inv.status === 'reversed' ||
          (inv.status === 'draft' && rejection != null) ? (
            <>
              {inv.status === 'reversed' && (
                <ListRow
                  title="Corrected"
                  subtitle="The original entry was reversed and replaced; the figures above are the corrected ones"
                />
              )}
              {inv.status === 'draft' && rejection != null && (
                <ListRow
                  title="Rejected — returned to draft"
                  subtitle={
                    rejection.resolved_at != null
                      ? `See the rejection notice above · ${absoluteDate(rejection.resolved_at)}`
                      : 'See the rejection notice above'
                  }
                />
              )}
            </>
          ) : null
        }
      />

      {/* Mount is reachable independent of `inv.status`: a successful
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
      {editSheet.epoch > 0 && (
        <InvoiceEditSheet
          key={`edit-${inv.id}-${editSheet.epoch}`}
          open={editSheet.isOpen}
          onOpenChange={(o) => !o && editSheet.close()}
          invoice={inv}
          onSaved={() => void invoicesQ.refetch()}
        />
      )}

      {correctSheet.epoch > 0 && (
        <CorrectSheet
          currency={inv.currency}
          key={`${inv.id}-${correctSheet.epoch}`}
          open={correctSheet.isOpen}
          onOpenChange={(o) => !o && correctSheet.close()}
          objectType="sales_invoice"
          objectId={inv.id}
          grossCents={inv.gross_amount}
          vatCents={inv.vat_amount}
          returnFocusFallback={correctedRef}
          onDone={() => void invoicesQ.refetch()}
        />
      )}

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this draft invoice?"
        body="The draft is removed permanently. Posted invoices can never be deleted — only corrected or credited."
        confirmLabel="Delete"
        destructive
        busy={busy}
        onConfirm={onDelete}
      />
    </div>
  );
}

import {
  BadRequestException,
  ConflictException,
  type PipeTransform,
} from '@nestjs/common';
import { createHash } from 'crypto';
import type { DraftVoucher } from '../voucher/types';
import type {
  TaxPreviewObjectType,
  TaxPreviewProjection,
  TaxPreviewSnapshot,
} from './tax-preview.types';

/**
 * The ONE seam behind `POST /api/{expenses,sales-invoices}/:id/tax-preview`
 * (packet 09a). It owns the request/response contract and the provisional
 * consistency guard; the tax decisions themselves stay in each domain's
 * existing `previewPatchedDraft` → `buildDraftVoucher`, which is the same
 * builder posting uses. Nothing here computes a rate, a line or a decision.
 *
 * Explicitly NOT allowed in a projection: `generateDraftVoucher` (it claims
 * bank-settlement usage and writes audit), the posting pipeline, settlement
 * claiming, and the advisory `CountryPluginRetrieval` preview (it diverges
 * from posting). Permitted side effects are only the existing FX reference
 * path's cache additions (`fx_reference_rate`, `fx_rate_probe`) when the
 * projection genuinely needs a rate.
 */

export const TAX_PREVIEW_NOTICE =
  'Provisional projection of the saved facts onto a draft entry. Nothing was ' +
  'posted, approved, reserved or sent; posting revalidates the current facts ' +
  'through the normal rules, policy, approval and period checks.';

/** Statuses whose saved facts may be projected; posted history has ledger reads. */
const PREVIEWABLE = new Set(['draft', 'pending']);

/**
 * A route id: a positive integer written normally (`/^\d+$/` and > 0). Not
 * `ParseIntPipe`, which accepts `0`; not a float or a sign.
 */
export class PositiveIntPipe implements PipeTransform<string, number> {
  transform(value: string): number {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) {
      throw new BadRequestException(
        `Invalid id "${String(value)}" — expected a positive integer.`,
      );
    }
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new BadRequestException(
        `Invalid id "${value}" — expected a positive integer.`,
      );
    }
    return id;
  }
}

/**
 * Reject ANY body content: this endpoint projects the saved facts and accepts
 * no business fields. An empty object is the only accepted body; unknown input
 * is refused, never silently ignored.
 */
export function assertEmptyPreviewBody(body: unknown): void {
  if (body === undefined || body === null) return;
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException(
      'This endpoint projects the saved facts and accepts no request body.',
    );
  }
  const keys = Object.keys(body);
  if (keys.length > 0) {
    throw new BadRequestException(
      `This endpoint projects the saved facts and accepts no fields (got: ${keys.join(', ')}).`,
    );
  }
}

/** Only draft/pending objects are projected; posted history is not recalculated. */
export function assertPreviewable(
  snapshot: TaxPreviewSnapshot,
  id: number,
): void {
  if (PREVIEWABLE.has(snapshot.status)) return;
  throw new ConflictException({
    code: 'tax_preview_status_unsupported',
    retryable: false,
    message: `Object ${id} is ${snapshot.status}; only draft or pending objects can be projected. Read the posted entry or use the correction flow.`,
  });
}

/**
 * Project within a provisional consistency check, WITHOUT a database
 * transaction (the projection may wait on the FX network, and a SQLite
 * transaction held across that would block every writer).
 *
 * Read the facts, project, read them again. Any movement — the eligible
 * status, the draft facts (amounts, counterparty, organisation VAT facts,
 * operator settlement selection), the organisation country/base currency, or
 * the object becoming posted — refuses the answer with 409 and retry
 * guidance. This bounds the race; it is not a reservation and posting still
 * rechecks everything itself.
 */
export async function withTaxPreviewGuard(
  id: number,
  snapshot: () => Promise<TaxPreviewSnapshot>,
  project: () => Promise<DraftVoucher>,
): Promise<{ draft: DraftVoucher; before: TaxPreviewSnapshot }> {
  const before = await snapshot();
  assertPreviewable(before, id);
  const draft = await project();
  const after = await snapshot();
  const moved =
    after.status !== before.status ||
    after.voucherId !== before.voucherId ||
    after.factsFingerprint !== before.factsFingerprint ||
    after.orgCountry !== before.orgCountry ||
    after.orgBaseCurrency !== before.orgBaseCurrency;
  if (moved) {
    throw new ConflictException({
      code: 'tax_preview_facts_moved',
      retryable: true,
      message: `Object ${id} changed while the projection was being computed. Refresh the document and request the projection again.`,
    });
  }
  assertPreviewable(after, id);
  return { draft, before };
}

/**
 * Build the public projection. The draft's `voucher_number` (the draft
 * placeholder `PENDING`) and any voucher identity are stripped: a projection
 * has no number and no voucher.
 */
export function buildTaxPreview(args: {
  type: TaxPreviewObjectType;
  id: number;
  before: TaxPreviewSnapshot;
  draft: DraftVoucher;
}): TaxPreviewProjection {
  const { type, id, before, draft } = args;
  const first = draft.lines[0];
  // Only the facts the builder actually used. The projection says it is
  // provisional at the top level; it does NOT invent per-rate metadata.
  const fx =
    first === undefined
      ? null
      : {
          rate: first.fx_rate,
          rate_date: first.fx_rate_date ?? null,
          source: first.fx_rate_source ?? null,
        };
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        type,
        id,
        before.status,
        before.factsFingerprint,
        before.orgCountry,
        before.orgBaseCurrency,
      ]),
    )
    .digest('hex');
  return {
    status: 'projected',
    object: { type, id, status: before.status },
    provisional: true,
    notice: TAX_PREVIEW_NOTICE,
    facts_fingerprint: fingerprint,
    assumptions:
      before.counterpartyId === null
        ? ['no_counterparty_treated_as_domestic']
        : [],
    tax_point_date: draft.tax_point_date,
    base_currency:
      draft.measured_base_currency ??
      draft.measured_basis?.base_currency ??
      null,
    lines: draft.lines,
    ...(draft.vat_decision !== undefined && {
      vat_decision: draft.vat_decision,
    }),
    ...(draft.input_vat_entitlement !== undefined && {
      input_vat_entitlement: draft.input_vat_entitlement,
    }),
    ...(draft.measured_basis !== undefined && {
      measured_basis: draft.measured_basis,
    }),
    bank_settlement:
      draft.bank_settlement === undefined
        ? null
        : {
            bank_transaction_id: draft.bank_settlement.bankTransactionId,
            statement_id: draft.bank_settlement.statementId,
            claimed: false,
          },
    fx,
  };
}

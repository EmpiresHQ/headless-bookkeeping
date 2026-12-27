import { supplierProposalSchema, triageResultSchema } from '../triage/types';

/**
 * The model's transport shape permits "not applicable" nulls. Mastra validates
 * it before returning control to Pass2, so normalization only after generate()
 * cannot repair a null rejected by the SDK itself.
 *
 * This is NOT the booking contract: every result still passes the unchanged
 * strict triageResultSchema below before entering the application.
 */
export const classificationOutputSchema = triageResultSchema.extend({
  tax_point_date: triageResultSchema.shape.tax_point_date.nullable(),
  supplier_proposal: triageResultSchema.shape.supplier_proposal.nullable(),
  // No customer lookup exists, so the model has no id to match against: a
  // customer is only ever proposed for creation by the operator.
  customer_proposal: supplierProposalSchema.options[1].nullable().optional(),
});

export function parseClassificationOutput(input: unknown) {
  if (typeof input !== 'object' || input === null) {
    return triageResultSchema.safeParse(input);
  }
  const normalized = { ...input } as Record<string, unknown>;
  // A null counterparty proposal is "none" for every kind: an expense has no
  // customer_proposal, an outgoing invoice no supplier_proposal. The transport
  // schema permits null; the booking contract wants the key absent.
  if (normalized.supplier_proposal === null)
    delete normalized.supplier_proposal;
  if (normalized.customer_proposal === null)
    delete normalized.customer_proposal;
  if (
    normalized.kind === 'not_a_document' &&
    normalized.tax_point_date === null
  ) {
    // Only an explicit non-booking decision has no accounting date. Missing
    // dates on purchases/sales stay errors.
    normalized.tax_point_date = '';
  }
  return triageResultSchema.safeParse(normalized);
}

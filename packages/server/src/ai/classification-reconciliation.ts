import { normalizeIdentifier } from '../entities/identifier-normalization';
import { TriageResult } from '../triage/types';
import { TriageContext, TriageEvidence } from './triage-context';

/**
 * Application-owned checks on a schema-valid final classification, shared by
 * Pass 2 and the vision document-analysis session (ADR-0046). Mutates
 * `result` in place: clears proposals on not_a_document and replaces a
 * matched supplier proposal with the deterministic lookup's entity id.
 *
 * Returns null when the result is acceptable, else the reason it is not (the
 * caller treats it as invalid output and may retry). Database ids never come
 * from the model: a `match` proposal is accepted only when the lookup of the
 * same attempt matched, and new-supplier identifiers must agree with the
 * evidence read from the document.
 */
export function reconcileClassification(
  result: TriageResult,
  evidence: TriageEvidence,
  context: TriageContext,
): string | null {
  if (result.kind === 'not_a_document') {
    // Non-accounting files carry no actionable accounting proposals,
    // even when the model fills optional fields from document text.
    result.gross_amount = 0;
    result.vat_amount = 0;
    result.category = '';
    delete result.supplier_proposal;
    delete result.customer_proposal;
  }

  // No customer lookup exists, so any customer id is the model's invention;
  // drafting would book the invoice against whichever entity holds it.
  if (
    result.kind === 'new_sales_invoice' &&
    result.customer_proposal?.mode === 'match'
  ) {
    return 'Model proposed an existing customer, but no customer lookup exists';
  }

  if (result.kind === 'new_expense') {
    if (evidence.kind !== 'new_expense') {
      return 'Expense classification has no purchase evidence context';
    }
    // Database IDs never originate from the final model response. Keep
    // observed identity from extraction for downstream contradiction checks.
    if (context.supplier.resolution === 'matched') {
      const proposal = result.supplier_proposal;
      const finalKey =
        proposal?.mode === 'match'
          ? proposal.observed_registration_key
          : proposal?.create_registration_key;
      const finalCountry =
        proposal?.mode === 'match'
          ? proposal.observed_country
          : proposal?.create_country;
      if (
        (finalKey &&
          normalizeIdentifier('registration_key', finalKey) !==
            normalizeIdentifier(
              'registration_key',
              evidence.evidence.registrationKey ?? '',
            )) ||
        (finalCountry && finalCountry !== context.supplier.country)
      ) {
        return 'Final supplier evidence contradicts deterministic lookup';
      }
      result.supplier_proposal = {
        mode: 'match',
        match_entity_id: context.supplier.matchEntityId,
        observed_country: evidence.evidence.country,
        observed_registration_key: evidence.evidence.registrationKey,
      };
    } else if (result.supplier_proposal?.mode === 'match') {
      return 'Model proposed an existing supplier without a deterministic match';
    } else if (result.supplier_proposal?.mode === 'create') {
      const proposal = result.supplier_proposal;
      const observed = evidence.evidence;
      const proposedKey = normalizeIdentifier(
        'registration_key',
        proposal.create_registration_key ?? '',
      );
      const observedKey = normalizeIdentifier(
        'registration_key',
        observed.registrationKey ?? '',
      );
      if (
        proposedKey !== observedKey ||
        !observed.country ||
        proposal.create_country !== observed.country
      ) {
        return 'New supplier identifiers contradict extracted evidence';
      }
    }
  }
  return null;
}

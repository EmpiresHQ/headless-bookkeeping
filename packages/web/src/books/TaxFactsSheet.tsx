import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { updateExpenseDraft, type ExpenseDetail } from '../api';
import { usePendingOperation } from '../lib/pendingOperation';
import { useUnsavedChanges } from '../lib/unsavedChanges';
import { invalidateBooks } from '../queries/books';
import { Button } from '../ui/Button';
import { Field, PendingFieldset, SelectInput, TextInput } from '../ui/Form';
import { Sheet } from '../ui/Sheet';
import { toastOk } from '../ui/toast';
import type { EuVatFacts } from './taxFacts';
import { TaxFactSuggestions, canSuggest } from './TaxFactSuggestions';
import type { TaxFactSuggestion } from './taxSuggestions';

/**
 * What the SAVE sends for the facts: a selection with no recorded fact at all
 * is ABSENT facts (`null`) — not `{}`. An empty object still looks like a
 * present fact set to the backend and bypasses its domestic fast path.
 *
 * Only genuinely empty sets are normalized: an explicit `false` is a recorded
 * fact, and unrepresented evidence/special-case keys survive (they stay in
 * `facts` and make the set non-empty).
 */
function factsToSave(facts: EuVatFacts): EuVatFacts | null {
  return Object.values(facts).some((value) => value !== undefined)
    ? facts
    : null;
}

const COUNTRIES = [
  ['receivingEstablishmentCountry', 'Receiving establishment country'],
  ['supplierEstablishmentCountry', 'Supplier establishment country'],
  ['goodsDestinationCountry', 'Goods destination country'],
  ['departureCountry', 'Departure country'],
] as const;
const BOOLEANS = [
  [
    'supplierNonEstablishedInPlace',
    'Supplier is not established at the place of supply',
  ],
  ['businessPurpose', 'Purchase is for business purposes'],
  ['buyerEvidence', 'Evidence identifies this business as the buyer'],
  ['importVatEvidence', 'Import VAT evidence is recorded'],
] as const;
const SUPPLY = [
  ['goods', 'Goods'],
  ['services', 'Services'],
] as const;
const RECIPIENT = [
  ['taxable_business', 'Taxable business'],
  ['non_taxable', 'Non-taxable recipient'],
  ['unknown', 'Unknown'],
] as const;
const MOVEMENT = [
  ['domestic', 'Domestic'],
  ['intra_community', 'Between EU member states'],
  ['import', 'Import'],
] as const;
const TREATMENT = [
  ['foreign_vat', 'Foreign VAT'],
  ['zero_rated', 'Zero-rated'],
  ['exempt', 'Exempt'],
  ['outside_scope', 'Outside scope'],
] as const;
const VEHICLE = [
  ['vessel', 'Vessel'],
  ['other', 'Other vehicle'],
] as const;
const ATTENDANCE = [
  ['physical', 'Physical'],
  ['virtual', 'Virtual'],
] as const;
const TRANSPORT = [
  ['ship', 'Ship'],
  ['aircraft', 'Aircraft'],
  ['train', 'Train'],
] as const;
const SPECIAL_CASE = [
  ['margin_scheme', 'Margin scheme'],
  ['use_and_enjoyment', 'Use and enjoyment'],
  ['transitional_rate', 'Transitional rate'],
] as const;

/** eu_vat_facts members are the ONLY names the tax-facts form can edit.
 *  Anything else the backend names (a rule, an unsupported national
 *  treatment) is not a dead-end button here. */
const EDITABLE_FACTS = new Set<string>([
  ...COUNTRIES.map(([key]) => key),
  ...BOOLEANS.map(([key]) => key),
  'supplyType',
  'recipientStatus',
  'goodsMovement',
  'documentTaxTreatment',
  'hireDays',
  'vehicleKind',
  'attendance',
  'onboard',
  'onboardIntraCommunity',
  'departureCountry',
  'transportMode',
  'internationalJourney',
  'specialCase',
  'route',
  'transportDistanceByCountry',
]);

/** A 2-letter country code, uppercased; '' when not a code. */
const countryCode = (value: string): string =>
  /^[A-Za-z]{2}$/.test(value.trim()) ? value.trim().toUpperCase() : '';

/** A recorded positive distance (km), or null when the text is not one. */
const positiveNumber = (value: string): number | null => {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** One editable journey leg; strings so an unfinished row stays visible. */
interface LegDraft {
  from: string;
  to: string;
  distance: string;
}

interface DistanceDraft {
  country: string;
  distance: string;
}

const legsOf = (facts: EuVatFacts): LegDraft[] =>
  (facts.route ?? []).map((leg) => ({
    from: leg.from,
    to: leg.to,
    distance: leg.distanceKm === undefined ? '' : String(leg.distanceKm),
  }));

const distancesOf = (facts: EuVatFacts): DistanceDraft[] =>
  (facts.transportDistanceByCountry ?? []).map((row) => ({
    country: row.country,
    distance: String(row.distanceKm),
  }));
const EDITED = EDITABLE_FACTS;

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | undefined;
  options: readonly (readonly [T, string])[];
  onChange: (value: T | undefined) => void;
}) {
  return (
    <Field label={label}>
      <SelectInput
        aria-label={label}
        value={value ?? ''}
        onChange={(event) =>
          onChange(options.find(([key]) => key === event.target.value)?.[0])
        }
      >
        <option value="">Not recorded</option>
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </SelectInput>
    </Field>
  );
}

/** Each opening captures the current saved facts. Unrepresented evidence and
 * special-case fields survive edits; empty controls remove only their own key. */
export function TaxFactsSheet({
  detail,
  open,
  onOpenChange,
}: {
  detail: ExpenseDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const [baseline] = useState<EuVatFacts>(() => {
    const {
      route: _route,
      transportDistanceByCountry: _d,
      hireDays: _h,
      ...rest
    } = { ...detail.eu_vat_facts };
    return rest;
  });
  const [facts, setFacts] = useState(baseline);
  const [confirmationSession] = useState(() => crypto.randomUUID());
  // Journey legs and per-country distances are separate rows so an unfinished
  // row stays visible (and is validated) instead of being silently dropped.
  const [baselineLegs] = useState<LegDraft[]>(() =>
    legsOf(detail.eu_vat_facts ?? {}),
  );
  const [legs, setLegs] = useState(baselineLegs);
  const [baselineDistances] = useState<DistanceDraft[]>(() =>
    distancesOf(detail.eu_vat_facts ?? {}),
  );
  const [distances, setDistances] = useState(baselineDistances);
  // A STRING buffer: an unfinished tap ("1." → "1.5") stays exactly as typed
  // and is validated; it is never coerced into a different number mid-entry.
  const [baselineHireDays] = useState<string>(() =>
    detail.eu_vat_facts?.hireDays === undefined
      ? ''
      : String(detail.eu_vat_facts.hireDays),
  );
  const [hireDays, setHireDays] = useState(baselineHireDays);
  // Previously saved empty sets can be explicitly cleared without recording
  // a made-up fact first. Absent facts still start as an untouched form.
  // Judged on the FULL recorded set: a route-only record is not "empty" just
  // because the route is edited through its own rows.
  const emptyRecorded =
    detail.eu_vat_facts != null && factsToSave(detail.eu_vat_facts) === null;
  const [error, setError] = useState<string | null>(null);
  const [specialOpen, setSpecialOpen] = useState(() => {
    const special = [
      'hireDays',
      'vehicleKind',
      'attendance',
      'onboard',
      'onboardIntraCommunity',
      'departureCountry',
      'transportMode',
      'internationalJourney',
      'specialCase',
      'goodsDestinationCountry',
      'goodsMovement',
      'documentTaxTreatment',
    ] as const;
    return (
      special.some((key) => baseline[key] !== undefined) ||
      baselineHireDays !== '' ||
      baselineLegs.length > 0 ||
      baselineDistances.length > 0 ||
      (detail.service_place_rule != null &&
        detail.service_place_rule !== 'general')
    );
  });
  const op = usePendingOperation('Save tax facts');
  const editable = detail.status === 'draft' || detail.status === 'pending';
  const guard = useUnsavedChanges({
    label: 'Tax facts',
    values: { facts, legs, distances, hireDays },
    baseline: {
      facts: baseline,
      legs: baselineLegs,
      distances: baselineDistances,
      hireDays: baselineHireDays,
    },
    active: open && editable,
  });
  const countryErrors = Object.fromEntries(
    COUNTRIES.map(([key]) => [
      key,
      facts[key] !== undefined && !/^[A-Z]{2}$/.test(facts[key])
        ? 'Use a 2-letter country code, e.g. EE'
        : null,
    ]),
  );
  const hireDaysError =
    hireDays.trim() !== '' &&
    (!/^[1-9]\d*$/.test(hireDays.trim()) ||
      !Number.isSafeInteger(Number(hireDays)))
      ? 'Use a whole number of days greater than zero'
      : null;
  const legErrors = legs.map((leg) => ({
    from: countryCode(leg.from) === '' ? 'Use a 2-letter country code' : null,
    to: countryCode(leg.to) === '' ? 'Use a 2-letter country code' : null,
    distance:
      leg.distance.trim() !== '' && positiveNumber(leg.distance) === null
        ? 'Use a positive number of km'
        : null,
  }));
  const distanceErrors = distances.map((row) => ({
    country:
      countryCode(row.country) === '' ? 'Use a 2-letter country code' : null,
    distance:
      positiveNumber(row.distance) === null
        ? 'Use a positive number of km'
        : null,
  }));
  const specialValid =
    hireDaysError === null &&
    legErrors.every(
      (e) => e.from === null && e.to === null && e.distance === null,
    ) &&
    distanceErrors.every((e) => e.country === null && e.distance === null);
  const valid =
    specialValid &&
    Object.values(countryErrors).every((value) => value === null);
  const extra = Object.keys(baseline).filter((key) => !EDITED.has(key));
  function isSessionConfirmation(reference: string): boolean {
    try {
      const parsed: unknown = JSON.parse(reference);
      return (
        typeof parsed === 'object' &&
        parsed !== null &&
        'confirmationSession' in parsed &&
        parsed.confirmationSession === confirmationSession
      );
    } catch {
      return false;
    }
  }
  function setFact<K extends keyof EuVatFacts>(key: K, value: EuVatFacts[K]) {
    const confirmedAt = new Date().toISOString();
    setFacts((current) => {
      const next = { ...current };
      if (value === undefined) delete next[key];
      else next[key] = value;
      const sessionEvidence = (
        e: NonNullable<EuVatFacts['evidence']>[number],
      ) => e.fact === key && isSessionConfirmation(e.reference);
      if (value !== current[key] && current.evidence?.some(sessionEvidence)) {
        next.evidence = current.evidence.filter((e) => !sessionEvidence(e));
        if (value !== undefined && value !== baseline[key]) {
          next.evidence.push({
            fact: key,
            source: 'human',
            reference: JSON.stringify({
              origin: 'human_edit_ai_tax_fact_suggestion_v1',
              confirmationSession,
              value,
            }),
            confirmedAt,
          });
        }
        if (next.evidence.length === 0 && baseline.evidence === undefined)
          delete next.evidence;
      }
      return next;
    });
  }
  function confirmSuggestion(suggestion: TaxFactSuggestion) {
    const reference = JSON.stringify({
      origin: 'ai_tax_fact_suggestion_v1',
      confirmationSession,
      value: suggestion.value,
      evidence: suggestion.evidence,
    });
    const confirmedAt = new Date().toISOString();
    setFacts((current) => {
      if (!canSuggest(current, suggestion.field)) return current;
      return {
        ...current,
        [suggestion.field]: suggestion.value,
        evidence: [
          ...(current.evidence ?? []),
          {
            fact: suggestion.field,
            source: 'human' as const,
            reference,
            confirmedAt,
          },
        ],
      };
    });
  }
  function save() {
    if (!editable || !valid) return;
    // Compose the recorded facts from the fields and the row drafts. An empty
    // list is ABSENT (key removed), never an empty array; an explicit `false`
    // and every unrepresented fact stay as recorded.
    const payload: EuVatFacts = { ...facts };
    delete payload.route;
    delete payload.transportDistanceByCountry;
    delete payload.hireDays;
    if (hireDays.trim() !== '') {
      payload.hireDays = Number(hireDays.trim());
    }
    if (legs.length > 0) {
      payload.route = legs.map((leg) => {
        const distanceKm =
          leg.distance.trim() === ''
            ? undefined
            : (positiveNumber(leg.distance) ?? undefined);
        return {
          from: countryCode(leg.from),
          to: countryCode(leg.to),
          ...(distanceKm !== undefined ? { distanceKm } : {}),
        };
      });
    }
    if (distances.length > 0) {
      payload.transportDistanceByCountry = distances.map((row) => ({
        country: countryCode(row.country),
        distanceKm: positiveNumber(row.distance) as number,
      }));
    }
    const started = op.run(
      async (ctx) => {
        await updateExpenseDraft(detail.id, {
          eu_vat_facts: factsToSave(payload),
        });
        ctx.check();
        await invalidateBooks(qc);
      },
      {
        onSuccess: () => {
          guard.release();
          toastOk('Tax facts saved — preview the entries again');
          onOpenChange(false);
        },
        onError: (cause) =>
          setError(cause instanceof Error ? cause.message : String(cause)),
      },
    );
    if (started) setError(null);
  }
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Tax facts"
      guard={guard}
      busy={op.pending}
    >
      <PendingFieldset pending={op.pending} status="Saving tax facts…">
        <div className="space-y-4 px-4 pb-6">
          <p className="text-sm text-ink-2">
            Record facts from the document or an explicit confirmation. Leave
            unknown facts unrecorded. Tax treatment is checked before posting.
          </p>
          {detail.status === 'pending' && (
            <p className="text-sm text-ink-2">
              Saving changes returns this expense to draft and replaces its
              pending approval.
            </p>
          )}
          {!editable && (
            <p role="status">This expense can no longer be edited.</p>
          )}
          <fieldset disabled={!editable} className="min-w-0 space-y-4">
            {editable && (
              <TaxFactSuggestions
                detail={detail}
                facts={facts}
                open={open}
                onConfirm={confirmSuggestion}
              />
            )}
            <Choice
              label="Supply type"
              value={facts.supplyType}
              options={SUPPLY}
              onChange={(value) => setFact('supplyType', value)}
            />
            <Choice
              label="Recipient status"
              value={facts.recipientStatus}
              options={RECIPIENT}
              onChange={(value) => setFact('recipientStatus', value)}
            />
            {COUNTRIES.map(([key, label]) => (
              <Field key={key} label={label} error={countryErrors[key]}>
                <TextInput
                  value={facts[key] ?? ''}
                  maxLength={2}
                  autoCapitalize="characters"
                  onChange={(event) =>
                    setFact(
                      key,
                      event.target.value.trim().toUpperCase() || undefined,
                    )
                  }
                />
              </Field>
            ))}
            {BOOLEANS.map(([key, label]) => (
              <Field key={key} label={label}>
                <SelectInput
                  aria-label={label}
                  value={
                    facts[key] === undefined ? '' : facts[key] ? 'yes' : 'no'
                  }
                  onChange={(event) =>
                    setFact(
                      key,
                      event.target.value === ''
                        ? undefined
                        : event.target.value === 'yes',
                    )
                  }
                >
                  <option value="">Not recorded</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </SelectInput>
              </Field>
            ))}
            <Choice
              label="Goods movement"
              value={facts.goodsMovement}
              options={MOVEMENT}
              onChange={(value) => setFact('goodsMovement', value)}
            />
            <Choice
              label="Tax treatment stated on document"
              value={facts.documentTaxTreatment}
              options={TREATMENT}
              onChange={(value) => setFact('documentTaxTreatment', value)}
            />

            {/* The remaining observations a special-service preview can ask
                for. Kept together (and open when one is already recorded) so
                the ordinary domestic form stays short; each control edits its
                OWN recorded fact — no treatment is inferred from it. */}
            <details
              className="rounded-xl border border-line bg-surface"
              open={specialOpen}
              onToggle={(event) => setSpecialOpen(event.currentTarget.open)}
            >
              <summary className="cursor-pointer select-none px-3 py-2 text-[13px] font-semibold">
                Special service facts
              </summary>
              <div className="space-y-4 px-3 pb-3">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">
                  Hire
                </h3>
                <Field
                  label="Hire duration (days)"
                  hint="Whole days, as stated on the document"
                  error={hireDaysError}
                >
                  <TextInput
                    inputMode="numeric"
                    value={hireDays}
                    onChange={(event) => setHireDays(event.target.value)}
                  />
                </Field>
                <Choice
                  label="Vehicle kind"
                  value={facts.vehicleKind}
                  options={VEHICLE}
                  onChange={(value) => setFact('vehicleKind', value)}
                />
                <Choice
                  label="Transport mode"
                  value={facts.transportMode}
                  options={TRANSPORT}
                  onChange={(value) => setFact('transportMode', value)}
                />
                <Choice
                  label="Attendance"
                  value={facts.attendance}
                  options={ATTENDANCE}
                  onChange={(value) => setFact('attendance', value)}
                />
                <Choice
                  label="Special case"
                  value={facts.specialCase}
                  options={SPECIAL_CASE}
                  onChange={(value) => setFact('specialCase', value)}
                />
                {(
                  [
                    ['onboard', 'Onboard catering'],
                    [
                      'onboardIntraCommunity',
                      'Intra-community passenger section',
                    ],
                    ['internationalJourney', 'International journey'],
                  ] as const
                ).map(([key, label]) => (
                  <Field key={key} label={label}>
                    <SelectInput
                      aria-label={label}
                      value={
                        facts[key] === undefined
                          ? ''
                          : facts[key]
                            ? 'yes'
                            : 'no'
                      }
                      onChange={(event) =>
                        setFact(
                          key,
                          event.target.value === ''
                            ? undefined
                            : event.target.value === 'yes',
                        )
                      }
                    >
                      <option value="">Not recorded</option>
                      <option value="yes">Yes</option>
                      <option value="no">No</option>
                    </SelectInput>
                  </Field>
                ))}

                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">
                  Journey legs
                </h3>
                {legs.map((leg, index) => (
                  <div
                    key={index}
                    className="space-y-2 rounded-xl border border-line p-2.5"
                  >
                    <p className="text-[12px] font-semibold">
                      Journey {index + 1}
                    </p>
                    <Field
                      label={`Journey ${index + 1} from`}
                      error={legErrors[index]?.from ?? null}
                    >
                      <TextInput
                        value={leg.from}
                        maxLength={2}
                        autoCapitalize="characters"
                        onChange={(event) =>
                          setLegs((current) =>
                            current.map((row, i) =>
                              i === index
                                ? {
                                    ...row,
                                    from: event.target.value
                                      .trim()
                                      .toUpperCase(),
                                  }
                                : row,
                            ),
                          )
                        }
                      />
                    </Field>
                    <Field
                      label={`Journey ${index + 1} to`}
                      error={legErrors[index]?.to ?? null}
                    >
                      <TextInput
                        value={leg.to}
                        maxLength={2}
                        autoCapitalize="characters"
                        onChange={(event) =>
                          setLegs((current) =>
                            current.map((row, i) =>
                              i === index
                                ? {
                                    ...row,
                                    to: event.target.value.trim().toUpperCase(),
                                  }
                                : row,
                            ),
                          )
                        }
                      />
                    </Field>
                    <Field
                      label={`Journey ${index + 1} distance (km)`}
                      hint="Optional — only when the document states it"
                      error={legErrors[index]?.distance ?? null}
                    >
                      <TextInput
                        inputMode="decimal"
                        value={leg.distance}
                        onChange={(event) =>
                          setLegs((current) =>
                            current.map((row, i) =>
                              i === index
                                ? { ...row, distance: event.target.value }
                                : row,
                            ),
                          )
                        }
                      />
                    </Field>
                    <button
                      type="button"
                      aria-label={`Remove journey ${index + 1}`}
                      onClick={() =>
                        setLegs((current) =>
                          current.filter((_, i) => i !== index),
                        )
                      }
                      className="min-h-11 text-[12px] font-semibold text-accent"
                    >
                      Remove journey {index + 1}
                    </button>
                  </div>
                ))}
                <Button
                  variant="secondary"
                  className="min-h-11"
                  onClick={() =>
                    setLegs((current) => [
                      ...current,
                      { from: '', to: '', distance: '' },
                    ])
                  }
                >
                  Add journey leg
                </Button>

                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">
                  Distance by country
                </h3>
                {distances.map((row, index) => (
                  <div
                    key={index}
                    className="space-y-2 rounded-xl border border-line p-2.5"
                  >
                    <Field
                      label={`Distance ${index + 1} country`}
                      error={distanceErrors[index]?.country ?? null}
                    >
                      <TextInput
                        value={row.country}
                        maxLength={2}
                        autoCapitalize="characters"
                        onChange={(event) =>
                          setDistances((current) =>
                            current.map((r, i) =>
                              i === index
                                ? {
                                    ...r,
                                    country: event.target.value
                                      .trim()
                                      .toUpperCase(),
                                  }
                                : r,
                            ),
                          )
                        }
                      />
                    </Field>
                    <Field
                      label={`Distance ${index + 1} (km)`}
                      error={distanceErrors[index]?.distance ?? null}
                    >
                      <TextInput
                        inputMode="decimal"
                        value={row.distance}
                        onChange={(event) =>
                          setDistances((current) =>
                            current.map((r, i) =>
                              i === index
                                ? { ...r, distance: event.target.value }
                                : r,
                            ),
                          )
                        }
                      />
                    </Field>
                    <button
                      type="button"
                      aria-label={`Remove distance ${index + 1}`}
                      onClick={() =>
                        setDistances((current) =>
                          current.filter((_, i) => i !== index),
                        )
                      }
                      className="min-h-11 text-[12px] font-semibold text-accent"
                    >
                      Remove distance {index + 1}
                    </button>
                  </div>
                ))}
                <Button
                  variant="secondary"
                  className="min-h-11"
                  onClick={() =>
                    setDistances((current) => [
                      ...current,
                      { country: '', distance: '' },
                    ])
                  }
                >
                  Add distance row
                </Button>
              </div>
            </details>
          </fieldset>
          {extra.length > 0 && (
            <p className="text-sm text-ink-2">
              Additional recorded facts are preserved: {extra.join(', ')}.
            </p>
          )}
          {error !== null && (
            <p role="alert" className="text-sm text-err">
              {error}
            </p>
          )}
          {!specialOpen && !specialValid && (
            <div role="alert" className="text-sm text-err">
              Complete or remove invalid special service facts before saving.
              <Button variant="secondary" onClick={() => setSpecialOpen(true)}>
                Review special service facts
              </Button>
            </div>
          )}
          <Button
            className="min-h-11 w-full"
            busy={op.pending}
            disabled={!editable || !valid || (!guard.dirty && !emptyRecorded)}
            onClick={save}
          >
            Save tax facts
          </Button>
        </div>
      </PendingFieldset>
    </Sheet>
  );
}

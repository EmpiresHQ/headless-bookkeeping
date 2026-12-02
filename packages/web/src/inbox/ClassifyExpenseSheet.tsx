import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HttpError } from '../auth';
import {
  getDocumentDetails,
  manualClassify,
  onboardEntity,
  type TriageOutcome,
  type ServicePlaceRule,
} from '../api';
import {
  amountError,
  centsToEuroInput,
  eurosToCents,
  signedMoney,
} from '../lib/money';
import { errorMessage, usePendingOperation } from '../lib/pendingOperation';
import { useUnsavedChanges } from '../lib/unsavedChanges';
import { inboxKeys } from '../queries/inbox';
import { sharedKeys } from '../queries/keys';
import { useCategories, useExpenses, useSuppliers } from '../queries/shared';
import { Button } from '../ui/Button';
import {
  Field,
  FormErrorSummary,
  PendingFieldset,
  SelectInput,
  TextInput,
  useFormErrors,
} from '../ui/Form';
import { toastErr } from '../ui/toast';
import {
  BlockedReason,
  lookupBlocker,
  lookupState,
  LookupNotice,
  NO_CATEGORIES,
  useEntityPick,
} from '../ui/Lookup';
import { SearchInput } from '../ui/SearchInput';
import { Sheet } from '../ui/Sheet';
import {
  declaredPlaceRule,
  normalizePlaceCountry,
  PlaceOfSupplyControls,
} from '../ui/PlaceOfSupplyControls';
import { DocumentSourcePane } from './DocumentSourcePane';

const CURRENCIES = ['EUR', 'DKK', 'USD', 'GBP', 'SEK', 'NOK'] as const;
const VAT_MARKINGS = [
  { value: '', label: 'None' },
  { value: 'S', label: 'S — Standard' },
  { value: 'Z', label: 'Z — Zero-rated' },
  { value: 'E', label: 'E — Exempt' },
] as const;

const EMPTY_CLASSIFY = {
  supplierId: null as number | null,
  category: '',
  gross: '',
  vat: '',
  currency: '',
  zeroVatConfirmed: false,
  date: '',
  vatMarking: '',
  invoiceNumber: '',
  placeRule: null as string | null,
  placeCountry: null as string | null,
  newName: '',
  newCountry: '',
  newRegKey: '',
};

/**
 * Triage flows 2/3 (low confidence / unknown category / classification
 * failed) — asset §3: everything the system knows is PREFILLED from the
 * PERSISTED classification (getDocumentDetails, ADR-0039) — this NEVER
 * re-runs OCR/LLM; "Retry AI" (elsewhere in the flow) is the explicit,
 * operator-triggered re-run. The operator verifies, not types. Recorded VAT
 * stays unchanged when the gross is edited. Category
 * chips are recent-first; the "usually X · N of M" hint is computed from
 * the picked supplier's real expense history (client-side — no
 * classification-memory endpoint exists).
 */
export function ClassifyExpenseSheet({
  documentId,
  open,
  onOpenChange,
  onDone,
}: {
  documentId: number;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone: (o: TriageOutcome) => void;
}) {
  const qc = useQueryClient();
  const detailsQ = useQuery({
    queryKey: inboxKeys.docDetails(documentId),
    queryFn: () => getDocumentDetails(documentId),
    enabled: open,
  });
  const categoriesQ = useCategories();
  const suppliersQ = useSuppliers();
  const expensesQ = useExpenses();

  // Checked against the supplier list (#260): a supplier created here is
  // authoritative over a cached list that predates it; a list successfully
  // fetched after the creation (or pick) that lacks it shows it as no longer
  // available (useEntityPick).
  const supplierPick = useEntityPick(suppliersQ);
  const supplier = supplierPick.entity;
  const setSupplier = supplierPick.set;
  const [supplierSearch, setSupplierSearch] = useState('');
  const [category, setCategory] = useState('');
  const [gross, setGross] = useState('');
  const [vat, setVat] = useState('');
  const [vatTouched, setVatTouched] = useState(false);
  const [zeroVatConfirmed, setZeroVatConfirmed] = useState(false);
  // null = untouched: remains blank until the persisted currency or
  // the operator sets it. A deliberate EUR pick is non-null, so a late
  // prefill cannot overwrite it (the old `cur === 'EUR'` check could).
  const [currencyChoice, setCurrencyChoice] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [vatMarking, setVatMarking] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  // Place-of-supply declaration (issue #403): a local foreign purchase
  // (accommodation, a restaurant meal) carries the supplier's own VAT; the
  // operator declares WHICH rule governs it and WHERE it physically took
  // place. Default: the general rule (no declaration).
  // Null-sentinel untouch tracking (the same reason `currencyChoice` uses
  // null): '' must be able to mean an EXPLICIT 'General' selection, so
  // 'untouched' is null — a late authoritative prefill fills ONLY a null
  // value and never stomps an explicit operator choice (issue #403).
  const [placeRule, setPlaceRule] = useState<string | null>(null);
  const [placeCountry, setPlaceCountry] = useState<string | null>(null);
  // The RECORDED declaration of the persisted classification (issue #403):
  // the authoritative prefill source — an untouched form keeps it (even a
  // rule the select does not offer); only an explicit choice changes it.
  const [prefilledRecordedRule, setPrefilledRecordedRule] = useState(
    null as ServicePlaceRule | null,
  );
  const [prefilledCountry, setPrefilledCountry] = useState<string | null>(null);
  const [showAllCats, setShowAllCats] = useState(false);
  const [prefilled, setPrefilled] = useState(false);
  // One operation for the sheet (issue #251): classifying and creating a
  // supplier never overlap; `running` only says which control shows it.
  const op = usePendingOperation('Classify');
  const [running, setRunning] = useState<'submit' | 'supplier'>('submit');
  const busy = op.pending && running === 'submit';
  const [creatingSupplier, setCreatingSupplier] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCountry, setNewCountry] = useState('');
  const [newRegKey, setNewRegKey] = useState('');
  const creating = op.pending && running === 'supplier';
  // What the prefill put in each field, committed in the SAME batch as the
  // prefill itself — so neither the empty pre-prefill form nor a prefilled
  // one reads as unsaved, while a field typed before or after the prefill
  // does (its value differs from what the prefill offered).
  const [prefillBase, setPrefillBase] = useState(EMPTY_CLASSIFY);

  // Prefill runs once the persisted facts land — via FUNCTIONAL updates, so
  // it only ever fills a field that is still at its untouched default. An
  // operator may already be typing by the time this effect fires; a plain
  // `setGross(aiValue)` would silently stomp on what they just entered. Each
  // updater reads the LATEST state at apply time, so this is race-safe
  // regardless of when the query settles relative to user input. When the
  // query settles with no usable classification, `prefilled` is still set —
  // it means "the prefill attempt finished" (empty form, no retries), not
  // "a classification was applied".
  useEffect(() => {
    const c = detailsQ.data?.classification;
    if (!prefilled && c != null && c.ok) {
      setGross((cur) =>
        cur === '' ? centsToEuroInput(c.result.gross_amount) : cur,
      );
      setVat((cur) =>
        !vatTouched && cur === '' ? centsToEuroInput(c.result.vat_amount) : cur,
      );
      setCurrencyChoice((cur) =>
        cur === null && c.result.currency !== '' ? c.result.currency : cur,
      );
      setDate((cur) => (cur === '' ? c.result.tax_point_date : cur));
      setCategory((cur) => (cur === '' ? c.result.category : cur));
      setVatMarking((cur) =>
        cur === '' ? (c.result.document_vat_marking ?? '') : cur,
      );
      setInvoiceNumber((cur) =>
        cur === '' ? (c.result.supplier_invoice_number ?? '') : cur,
      );
      // The RECORDED place-of-supply declaration (issue #403): a reopened
      // manual-classify form prefills the SAVED declaration, so an
      // untouched submit re-sends it (an explicit 'General' choice is the
      // only clear). Untouched-only, like every other prefill here.
      // Null-sentinel (issue #403): ONLY an untouched (null) value is
      // prefilled — an explicit '' (a deliberate 'General' selection) or any
      // other operator choice survives the late authoritative prefill.
      setPlaceRule((cur) =>
        cur === null ? (c.result.service_place_rule ?? '') : cur,
      );
      setPrefilledRecordedRule(c.result.service_place_rule ?? null);
      setPrefilledCountry(c.result.place_of_supply_country ?? null);
      setPlaceCountry((cur) =>
        cur === null ? (c.result.place_of_supply_country ?? '') : cur,
      );
      // Seed the inline "New supplier…" create fields too — untouched-only,
      // same functional-update pattern, so a field the operator already typed
      // into (or the search-text fallback below) is never clobbered.
      const ex = c.extracted_supplier;
      if (ex != null) {
        setNewName((cur) => (cur === '' ? (ex.name ?? '') : cur));
        setNewCountry((cur) => (cur === '' ? (ex.country ?? '') : cur));
        setNewRegKey((cur) => (cur === '' ? (ex.registration_key ?? '') : cur));
      }
      setPrefillBase({
        ...EMPTY_CLASSIFY,
        category: c.result.category,
        gross: centsToEuroInput(c.result.gross_amount),
        vat: centsToEuroInput(c.result.vat_amount),
        currency: c.result.currency,
        date: c.result.tax_point_date,
        vatMarking: c.result.document_vat_marking ?? '',
        invoiceNumber: c.result.supplier_invoice_number ?? '',
        placeRule: c.result.service_place_rule ?? '',
        placeCountry: c.result.place_of_supply_country ?? '',
        newName: ex?.name ?? '',
        newCountry: ex?.country ?? '',
        newRegKey: ex?.registration_key ?? '',
      });
      setPrefilled(true);
    } else if (
      !prefilled &&
      detailsQ.data !== undefined &&
      (c == null || !c.ok)
    ) {
      setPrefilled(true);
    }
  }, [detailsQ.data, prefilled, vatTouched]);

  // The supplier search and "show all" are view state, not input. Values
  // are compared as displayed (an unknown currency remains blank).
  const guard = useUnsavedChanges({
    label: 'Classify',
    active: open,
    values: {
      zeroVatConfirmed,
      supplierId: supplier?.id ?? null,
      category,
      gross,
      vat,
      currency: currencyChoice ?? '',
      date,
      vatMarking,
      invoiceNumber,
      placeRule,
      placeCountry,
      newName,
      newCountry,
      newRegKey,
    },
    baseline: prefillBase,
  });

  const onGrossChange = (value: string) => setGross(value);

  const categories = categoriesQ.data ?? [];
  const expenses = expensesQ.data ?? [];

  // Recent-first chip ordering: latest tax_point_date per category key.
  const orderedCategories = useMemo(() => {
    const lastUsed = new Map<string, string>();
    for (const e of expenses) {
      const prev = lastUsed.get(e.category);
      if (prev === undefined || e.tax_point_date > prev) {
        lastUsed.set(e.category, e.tax_point_date);
      }
    }
    return [...categories].sort((a, b) =>
      (lastUsed.get(b.key) ?? '').localeCompare(lastUsed.get(a.key) ?? ''),
    );
  }, [categories, expenses]);

  const visibleCats = useMemo(() => {
    if (showAllCats) return orderedCategories;
    const top = orderedCategories.slice(0, 4);
    const selected = orderedCategories.find((c) => c.key === category);
    return selected !== undefined && !top.includes(selected)
      ? [selected, ...top.slice(0, 3)]
      : top;
  }, [orderedCategories, showAllCats, category]);

  // "Usually X · N of M" — real history of the picked supplier.
  const usuallyHint = useMemo(() => {
    if (supplier === null) return null;
    const es = expenses.filter((e) => e.supplier_id === supplier.id);
    if (es.length < 2) return null;
    const counts = new Map<string, number>();
    for (const e of es)
      counts.set(e.category, (counts.get(e.category) ?? 0) + 1);
    const [topKey, topCount] = [...counts.entries()].sort(
      (a, b) => b[1] - a[1],
    )[0];
    const label = categories.find((c) => c.key === topKey)?.label ?? topKey;
    return `Usually ${label} · ${topCount} of ${es.length}`;
  }, [supplier, expenses, categories]);

  const currency = currencyChoice ?? '';
  // A persisted currency outside the fixed list stays selectable, so the
  // select never shows a different value than the payload carries.
  const currencyOptions: readonly string[] = (
    CURRENCIES as readonly string[]
  ).includes(currency)
    ? CURRENCIES
    : [...CURRENCIES, currency];

  const grossCents = eurosToCents(gross);
  const vatCents = eurosToCents(vat);
  const needsZeroConfirmation =
    vatCents === 0 && !vatTouched && !zeroVatConfirmed;
  // Issue #260: a loading/failed list is not an empty one. The category —
  // including one the prefill supplied — must be one the (usable) list
  // offers; a supplier a later list no longer has must be changed.
  const categoryGone =
    category !== '' &&
    categoriesQ.data !== undefined &&
    !categoriesQ.data.some((c) => c.key === category);
  const blocker =
    lookupBlocker(categoriesQ, 'categories') ??
    (categoriesQ.data?.length === 0 ? NO_CATEGORIES : null) ??
    (categoryGone
      ? `The category “${category}” is not in the category list — choose one.`
      : null) ??
    (supplier === null ? lookupBlocker(suppliersQ, 'suppliers') : null) ??
    (supplierPick.gone
      ? 'The chosen supplier is no longer available — change it.'
      : null);
  // Field feedback (issue #265), against the manual-classify EXPENSE arm:
  // supplier id required, category, whole-cent gross > 0 and VAT >= 0, a
  // 3-letter currency, a YYYY-MM-DD date. A prefilled value is checked like
  // a typed one; it turns red only after a blur or a submit attempt.
  const fieldValues = {
    vatConfirmation: zeroVatConfirmed || vatTouched,
    supplier: supplier?.id ?? null,
    gross,
    vat,
    date,
    currency,
    category,
    vatMarking,
    invoiceNumber,
  };
  const v = useFormErrors<keyof typeof fieldValues>({
    values: fieldValues,
    errors: {
      supplier:
        supplier === null ? 'Choose a supplier, or add a new one' : null,
      gross: amountError(gross, {
        blank: 'Enter the amount',
        sign: 'positive',
        what: 'The amount',
      }),
      vat: amountError(vat, {
        blank: 'Enter the VAT — 0.00 if there is none',
        sign: 'nonNegative',
        what: 'VAT',
      }),
      date:
        date === ''
          ? 'Pick the date'
          : !/^\d{4}-\d{2}-\d{2}$/.test(date)
            ? `“${date}” is not a date — pick one`
            : null,
      currency: !/^[A-Z]{3}$/.test(currency)
        ? 'Choose a 3-letter currency code'
        : null,
      category: category === '' ? 'Choose a category' : null,
      vatMarking: null,
      invoiceNumber: null,
      vatConfirmation: needsZeroConfirmation
        ? 'Confirm that the document states zero VAT, or edit the VAT amount'
        : null,
    },
    labels: {
      vatConfirmation: 'Zero VAT confirmation',
      supplier: 'Supplier',
      gross: `Amount (${currency})`,
      vat: `VAT (${currency})`,
      date: 'Date',
      currency: 'Currency',
      category: 'Category',
      vatMarking: 'VAT marking',
      invoiceNumber: 'Invoice number',
    },
    serverFields: {
      supplier_id: 'supplier',
      gross_amount: 'gross',
      vat_amount: 'vat',
      tax_point_date: 'date',
      currency: 'currency',
      category: 'category',
      document_vat_marking: 'vatMarking',
      supplier_invoice_number: 'invoiceNumber',
    },
  });

  const submit = () => {
    if (blocker !== null || !v.attempt()) return;
    if (supplier === null || grossCents === null || vatCents === null) return;
    const sent = { ...fieldValues, placeRule, placeCountry };
    const req = {
      supplier_id: supplier.id,
      category,
      document_vat_marking: vatMarking !== '' ? vatMarking : null,
      gross_amount: grossCents,
      vat_amount: vatCents,
      currency,
      tax_point_date: date,
      supplier_invoice_number: invoiceNumber !== '' ? invoiceNumber : null,
      // The declaration is ALWAYS sent (issue #403): 'general' is the
      // server's explicit CLEAR of an earlier held draft's declared exception
      // (a reclassification that goes back to the general rule must not
      // silently keep the old local classification); an UNTOUCHED prefilled
      // recorded rule — including one the select does not offer — is
      // re-sent as recorded.
      service_place_rule: declaredPlaceRule(
        placeRule ?? prefilledRecordedRule ?? '',
        prefilledRecordedRule,
      ),
      // An exception without a country is an incomplete declaration — the
      // server holds with the fact named; require it here first. Untouched
      // (null) place fields send the RECORDED declaration.
      place_of_supply_country:
        (placeRule ?? prefilledRecordedRule ?? '') !== '' &&
        (placeCountry ?? prefilledCountry ?? '').trim() !== ''
          ? normalizePlaceCountry(placeCountry ?? prefilledCountry ?? '')
          : null,
    };
    const started = op.run(() => manualClassify(documentId, req), {
      onSuccess: (outcome) => {
        guard.release();
        onDone(outcome);
      },
      onError: (e) => {
        toastErr(errorMessage(e));
        // Kept in the form, at the field the server named (issue #265).
        v.failed(e, sent);
      },
    });
    if (started) setRunning('submit');
  };

  const newValues = { newName, newCountry, newRegKey };
  const nv = useFormErrors({
    values: newValues,
    errors: {
      newName: newName.trim() === '' ? "Enter the supplier's name" : null,
      newCountry:
        newCountry.trim() === '' ? 'Enter the country code, e.g. EE' : null,
      newRegKey:
        newRegKey.trim() === ''
          ? 'Enter the registration key — a supplier needs one'
          : null,
    },
    labels: { newName: 'Name', newCountry: 'Country', newRegKey: 'Reg. key' },
    serverFields: {
      name: 'newName',
      country: 'newCountry',
      registrationKey: 'newRegKey',
    },
  });

  const onCreateSupplier = () => {
    if (!nv.attempt()) return;
    const req = {
      role: 'supplier' as const,
      name: newName.trim(),
      country: newCountry.trim(),
      registrationKey: newRegKey.trim(),
    };
    const sent = newValues;
    let accepted = false;
    const started = op.run(
      async (ctx) => {
        const entity = await onboardEntity(req);
        accepted = true;
        ctx.check();
        await qc.invalidateQueries({ queryKey: sharedKeys.entities });
        return entity;
      },
      {
        onSuccess: (entity) => {
          setSupplier(entity, { created: true });
          setCreatingSupplier(false);
        },
        onError: (e) => {
          toastErr(errorMessage(e));
          if (accepted) return;
          nv.failed(
            e,
            sent,
            e instanceof HttpError && e.validation === null
              ? 'Adding the supplier was not confirmed — your input is kept. Search the list before adding it again, in case it was stored.'
              : undefined,
          );
        },
      },
    );
    if (started) setRunning('supplier');
  };

  const supplierListState = lookupState(suppliersQ);
  const supplierMatches = (suppliersQ.data ?? [])
    .filter((s) => s.name.toLowerCase().includes(supplierSearch.toLowerCase()))
    .slice(0, 5);

  const detailsClassification = detailsQ.data?.classification;
  const noSavedFacts =
    detailsQ.data !== undefined &&
    (detailsClassification == null || !detailsClassification.ok);

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Classify"
      guard={guard}
      source={<DocumentSourcePane documentId={documentId} active={open} />}
      busy={op.pending}
    >
      <PendingFieldset pending={op.pending} className="space-y-3 px-5 pb-2">
        {detailsQ.isPending && (
          <p className="text-[13px] text-ink-2">Loading the saved facts…</p>
        )}
        {detailsQ.isError && (
          <p className="text-[13px] font-semibold text-err">
            Could not load the saved facts — fill in manually
          </p>
        )}
        {noSavedFacts && (
          <p className="text-[13px] text-ink-2">
            No saved AI facts — fill in manually, or use Retry AI for a fresh
            run.
          </p>
        )}

        {supplier === null && !creatingSupplier && (
          <Field label="Supplier" group required error={v.error('supplier')}>
            <SearchInput
              {...v.bind('supplier')}
              aria-label="Search suppliers"
              aria-invalid={v.error('supplier') !== null ? true : undefined}
              value={supplierSearch}
              onChange={setSupplierSearch}
              placeholder="Search suppliers…"
            />
            <div className="mt-1 overflow-hidden rounded-xl bg-surface">
              {supplierMatches.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSupplier(s)}
                  className="flex w-full items-center justify-between border-b border-line px-3.5 py-2.5 text-left text-[14px] font-semibold last:border-b-0"
                >
                  {s.name}
                  <span className="text-[12px] font-normal text-ink-2">
                    {s.country}
                  </span>
                </button>
              ))}
              {suppliersQ.data !== undefined &&
                supplierMatches.length === 0 && (
                  <p className="px-3.5 py-2.5 text-[12.5px] text-ink-2">
                    {supplierListState === 'stale'
                      ? 'No matches in the list loaded earlier — it could not be refreshed'
                      : 'No matches — create it with “New supplier…” below'}
                  </p>
                )}
            </div>
            {suppliersQ.data === undefined && (
              <p className="mt-1 text-[12.5px] text-ink-2">
                Without the supplier list an existing supplier may not be shown
                — create one only if you are sure it is new.
              </p>
            )}
            <button
              type="button"
              onClick={() => {
                // Fallback only — never clobbers a name already seeded from
                // the AI extraction (or typed by the operator).
                setNewName((cur) => (cur === '' ? supplierSearch : cur));
                setCreatingSupplier(true);
              }}
              className="mt-1.5 text-[13px] font-semibold text-accent"
            >
              New supplier…
            </button>
          </Field>
        )}

        {supplier === null && creatingSupplier && (
          <div
            id={v.idOf('supplier')}
            tabIndex={-1}
            role="group"
            aria-label="New supplier"
            className="space-y-3 outline-none"
          >
            {v.error('supplier') !== null && (
              <p className="text-xs text-err">{v.error('supplier')}</p>
            )}
            <Field label="Name" required error={nv.error('newName')}>
              <TextInput
                {...nv.bind('newName')}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </Field>
            <div className="flex gap-2.5">
              <div className="flex-1">
                <Field label="Country" required error={nv.error('newCountry')}>
                  <TextInput
                    {...nv.bind('newCountry')}
                    value={newCountry}
                    onChange={(e) => setNewCountry(e.target.value)}
                  />
                </Field>
              </div>
              <div className="flex-1">
                <Field
                  label="Reg. key"
                  required
                  hint="Identity of the supplier"
                  error={nv.error('newRegKey')}
                >
                  <TextInput
                    {...nv.bind('newRegKey')}
                    value={newRegKey}
                    onChange={(e) => setNewRegKey(e.target.value)}
                  />
                </Field>
              </div>
            </div>
            <FormErrorSummary form={nv} />
            <Button
              className="w-full"
              busy={creating}
              onClick={onCreateSupplier}
            >
              Add supplier
            </Button>
            <button
              type="button"
              onClick={() => setCreatingSupplier(false)}
              className="w-full text-center text-[13px] font-semibold text-accent"
            >
              Back to search
            </button>
          </div>
        )}

        {supplier !== null && (
          <Field
            label="Supplier"
            group
            error={
              supplierPick.gone
                ? 'This supplier is no longer available — change it'
                : v.error('supplier')
            }
          >
            <div className="flex items-center justify-between rounded-xl border border-line bg-surface px-3 py-2.5">
              <span className="text-[15px] font-semibold">
                {supplier.name}
                {supplierPick.gone && ' (not available)'}
              </span>
              <button
                id={v.idOf('supplier')}
                type="button"
                onClick={() => setSupplier(null)}
                className="text-[13px] font-semibold text-accent"
              >
                Change
              </button>
            </div>
          </Field>
        )}
        {/* Shown in every supplier state — searching, creating or picked:
            a failed load/refresh and its Retry never disappear (#260). */}
        <LookupNotice query={suppliersQ} what="suppliers" />

        <div className="flex gap-2.5">
          <div className="flex-1">
            <Field
              label={`Amount (${currency})`}
              required
              error={v.error('gross')}
              hint="Recorded amount from the document"
            >
              <TextInput
                {...v.bind('gross')}
                aria-label={`Amount (${currency})`}
                inputMode="decimal"
                value={gross}
                onChange={(e) => onGrossChange(e.target.value)}
              />
            </Field>
          </div>
          <div className="flex-1">
            <Field
              label={`VAT (${currency})`}
              required
              error={v.error('vat')}
              hint={
                vatTouched && vat.trim() === ''
                  ? 'Required — enter 0.00 if there is no VAT'
                  : 'edit if the receipt differs'
              }
            >
              <TextInput
                {...v.bind('vat')}
                aria-label={`VAT (${currency})`}
                inputMode="decimal"
                value={vat}
                onChange={(e) => {
                  setVatTouched(true);
                  setVat(e.target.value);
                }}
              />
            </Field>
          </div>
        </div>

        {vatCents === 0 && !vatTouched && (
          <Field
            label="Zero VAT confirmation"
            group
            error={v.error('vatConfirmation')}
          >
            <label className="flex min-h-11 items-center gap-2 text-sm text-ink-2">
              <input
                type="checkbox"
                {...v.bind('vatConfirmation')}
                checked={zeroVatConfirmed}
                onChange={(event) => setZeroVatConfirmed(event.target.checked)}
              />
              I checked the document: VAT is zero
            </label>
          </Field>
        )}

        <div className="flex gap-2.5">
          <div className="flex-1">
            <Field label="Date" required error={v.error('date')}>
              <TextInput
                {...v.bind('date')}
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </Field>
          </div>
          <div className="flex-1">
            <Field label="Currency" error={v.error('currency')}>
              <SelectInput
                {...v.bind('currency')}
                aria-label="Currency"
                value={currency}
                onChange={(e) => setCurrencyChoice(e.target.value)}
              >
                <option value="">Choose currency…</option>
                {currencyOptions.filter(Boolean).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </SelectInput>
            </Field>
          </div>
        </div>

        <PlaceOfSupplyControls
          placeRule={placeRule ?? prefilledRecordedRule ?? ''}
          onPlaceRuleChange={setPlaceRule}
          placeCountry={placeCountry ?? prefilledCountry ?? ''}
          onPlaceCountryChange={setPlaceCountry}
          storedRule={prefilledRecordedRule}
        />

        <Field
          label="Category"
          hint={usuallyHint ?? undefined}
          error={
            categoryGone
              ? 'Not in the category list — choose a category'
              : categoriesQ.data?.length === 0
                ? NO_CATEGORIES
                : v.error('category')
          }
          group
          required
        >
          <div
            id={v.idOf('category')}
            tabIndex={-1}
            className="flex flex-wrap gap-1.5 outline-none"
          >
            {/* The chosen key is never hidden: one the list lacks (or that
                cannot be checked yet) stays visible, marked. */}
            {category !== '' &&
              (categoriesQ.data === undefined || categoryGone) && (
                <span
                  aria-label={`${category} (${categoryGone ? 'not available' : 'unverified'})`}
                  className="rounded-full border border-dashed border-line bg-surface px-3 py-1.5 text-[12px] font-semibold text-ink-2"
                >
                  {category} ({categoryGone ? 'not available' : 'unverified'})
                </span>
              )}
            {visibleCats.map((c) => (
              <button
                key={c.key}
                type="button"
                aria-label={c.label}
                aria-pressed={category === c.key}
                onClick={() => setCategory(c.key)}
                className={`rounded-full px-3 py-1.5 text-[12px] font-semibold ${
                  category === c.key
                    ? 'bg-accent-deep text-white'
                    : 'border border-line bg-surface text-ink-2'
                }`}
              >
                {c.label}
              </button>
            ))}
            {!showAllCats && orderedCategories.length > visibleCats.length && (
              <button
                type="button"
                aria-label="All…"
                onClick={() => setShowAllCats(true)}
                className="rounded-full border border-line bg-surface px-3 py-1.5 text-[12px] font-semibold text-ink-2"
              >
                All…
              </button>
            )}
          </div>
          <LookupNotice query={categoriesQ} what="categories" />
        </Field>

        <div className="flex gap-2.5">
          <div className="flex-1">
            <Field label="VAT marking" error={v.error('vatMarking')}>
              <SelectInput
                {...v.bind('vatMarking')}
                value={vatMarking}
                onChange={(e) => setVatMarking(e.target.value)}
              >
                {VAT_MARKINGS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </SelectInput>
            </Field>
          </div>
          <div className="flex-1">
            <Field label="Invoice number" error={v.error('invoiceNumber')}>
              <TextInput
                {...v.bind('invoiceNumber')}
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
              />
            </Field>
          </div>
        </div>

        <FormErrorSummary form={v} blocked={blocker !== null} />
        <Button
          className="w-full"
          busy={busy}
          disabled={blocker !== null}
          onClick={submit}
        >
          {grossCents !== null && grossCents > 0
            ? `Create expense · ${signedMoney(-grossCents, currency)}`
            : 'Create expense'}
        </Button>
        <BlockedReason reason={blocker} />
      </PendingFieldset>
    </Sheet>
  );
}

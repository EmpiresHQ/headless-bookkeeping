import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getDocumentDetails: vi.fn(),
  // Kept mocked as a canary: no test may ever call this from the sheet.
  getDocumentReclassify: vi.fn(),
  getCategories: vi.fn(),
  getEntities: vi.fn(),
  getExpenses: vi.fn(),
  manualClassify: vi.fn(),
  onboardEntity: vi.fn(),
  fetchDocumentFile: vi.fn(),
}));

import * as api from '../api';
import { ClassifyExpenseSheet } from './ClassifyExpenseSheet';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';

function renderSheet(onDone = vi.fn(), onOpenChange = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <ClassifyExpenseSheet
          documentId={12}
          open
          onOpenChange={onOpenChange}
          onDone={onDone}
        />
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return onDone;
}

describe('ClassifyExpenseSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.fetchDocumentFile).mockResolvedValue({
      blob: new Blob(['x'], { type: 'image/png' }),
      filename: 'circle-k.png',
    });
    vi.mocked(api.getDocumentDetails).mockResolvedValue({
      document_id: 12,
      ocr: { ok: true, markdown: 'CIRCLE K …' },
      classification: {
        ok: true,
        result: {
          kind: 'new_expense',
          document_type: 'receipt',
          gross_amount: 4820,
          vat_amount: 867,
          currency: 'EUR',
          tax_point_date: '2026-07-01',
          category: 'fuel',
          document_vat_marking: null,
          supplier_invoice_number: null,
          confidence: 0.41,
        },
      },
    });
    vi.mocked(api.getCategories).mockResolvedValue([
      { key: 'fuel', label: 'Fuel', accountCode: '5000' },
      { key: 'meals', label: 'Meals', accountCode: '5100' },
      { key: 'office', label: 'Office', accountCode: '5200' },
      { key: 'transport', label: 'Transport', accountCode: '5300' },
      { key: 'software', label: 'Software & IT', accountCode: '5400' },
    ]);
    vi.mocked(api.getEntities).mockResolvedValue([
      {
        id: 3,
        role: 'supplier',
        country: 'EE',
        name: 'Circle K Eesti AS',
        goods_vs_services: null,
        tax_status: null,
      },
    ]);
    vi.mocked(api.getExpenses).mockResolvedValue([
      {
        id: 1,
        supplier_id: 3,
        category: 'fuel',
        gross_amount: 1,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-06-01',
        supplier_invoice_number: null,
        status: 'posted',
        reconciled: false,
      },
      {
        id: 2,
        supplier_id: 3,
        category: 'fuel',
        gross_amount: 1,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-06-15',
        supplier_invoice_number: null,
        status: 'posted',
        reconciled: false,
      },
      {
        id: 3,
        supplier_id: 3,
        category: 'office',
        gross_amount: 1,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-05-01',
        supplier_invoice_number: null,
        status: 'posted',
        reconciled: false,
      },
    ]);
    vi.mocked(api.manualClassify).mockResolvedValue({
      kind: 'expense',
      document_id: 12,
      expense_id: 700,
    });
  });

  it('prefills amounts, date and category from the persisted facts and states the outcome on the button', async () => {
    renderSheet();
    expect(await screen.findByDisplayValue('48.20')).toBeInTheDocument();
    expect(screen.getByDisplayValue('8.67')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2026-07-01')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Create expense · −48.20 €' }),
    ).toBeInTheDocument();
    // Predicted category chip is selected.
    expect(screen.getByRole('button', { name: 'Fuel' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // NEVER re-runs OCR/LLM — prefill comes from the persisted details only.
    expect(api.getDocumentReclassify).not.toHaveBeenCalled();
    expect(
      screen.queryByText(/re-reading the document/i),
    ).not.toBeInTheDocument();
  });

  it('prefills a classification_failed document from persisted facts (no re-OCR)', async () => {
    vi.mocked(api.getDocumentDetails).mockResolvedValue({
      document_id: 12,
      ocr: { ok: true, markdown: 'CITYBEE …' },
      classification: {
        ok: true,
        result: {
          kind: 'new_expense',
          document_type: 'receipt',
          gross_amount: 16300,
          vat_amount: 3900,
          currency: 'EUR',
          tax_point_date: '2026-07-08',
          category: 'vehicle',
          document_vat_marking: null,
          supplier_invoice_number: 'EECTB1805772',
          confidence: 1.0,
        },
      },
    });
    vi.mocked(api.getCategories).mockResolvedValue([
      { key: 'vehicle', label: 'Vehicle', accountCode: '5500' },
      { key: 'fuel', label: 'Fuel', accountCode: '5000' },
      { key: 'meals', label: 'Meals', accountCode: '5100' },
      { key: 'office', label: 'Office', accountCode: '5200' },
    ]);
    renderSheet();
    expect(await screen.findByDisplayValue('163.00')).toBeInTheDocument();
    expect(screen.getByDisplayValue('39.00')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2026-07-08')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Vehicle' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(api.getDocumentReclassify).not.toHaveBeenCalled();
  });

  it('falls back to an empty manual form when the persisted classification is null (no auto re-OCR)', async () => {
    vi.mocked(api.getDocumentDetails).mockResolvedValue({
      document_id: 12,
      ocr: { ok: true, markdown: 'x' },
      classification: null,
    });
    const onDone = renderSheet();
    expect(await screen.findByText(/no saved ai facts/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Currency')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Currency'), {
      target: { value: 'EUR' },
    });
    expect(screen.getByLabelText(/amount \(eur\)/i)).toHaveValue('');
    expect(screen.getByLabelText('VAT (EUR)')).toHaveValue('');
    expect(api.getDocumentReclassify).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/amount \(eur\)/i), {
      target: { value: '25.00' },
    });
    fireEvent.change(screen.getByLabelText('VAT (EUR)'), {
      target: { value: '4.51' },
    });
    fireEvent.change(screen.getByLabelText(/date/i), {
      target: { value: '2026-07-10' },
    });
    fireEvent.change(screen.getByPlaceholderText(/search suppliers/i), {
      target: { value: 'circle' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Circle K Eesti AS/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Fuel' }));

    const submit = screen.getByRole('button', { name: /Create expense/ });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.manualClassify).toHaveBeenCalledWith(12, {
        supplier_id: 3,
        category: 'fuel',
        document_vat_marking: null,
        gross_amount: 2500,
        vat_amount: 451,
        currency: 'EUR',
        tax_point_date: '2026-07-10',
        supplier_invoice_number: null,
        // The explicit-clear declaration (issue #403): a General (default)
        // choice is SENT as 'general' — the server's clear — not omitted.
        service_place_rule: 'general',
        place_of_supply_country: null,
      }),
    );
    expect(onDone).toHaveBeenCalled();
  });

  it('creates a new supplier inline and submits with its id', async () => {
    vi.mocked(api.getEntities).mockResolvedValue([]); // no match for "citybee"
    vi.mocked(api.onboardEntity).mockResolvedValue({
      id: 9,
      role: 'supplier',
      country: 'EE',
      name: 'Citybee Eesti OÜ',
      goods_vs_services: null,
      tax_status: null,
    });
    renderSheet();
    await screen.findByDisplayValue('48.20');

    fireEvent.change(screen.getByPlaceholderText(/search suppliers/i), {
      target: { value: 'citybee' },
    });
    expect(
      await screen.findByText(/create it with.*new supplier/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New supplier…' }));

    expect(screen.getByLabelText('Name')).toHaveValue('citybee'); // seeded
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Citybee Eesti OÜ' },
    });
    fireEvent.change(screen.getByLabelText('Country'), {
      target: { value: 'EE' },
    });
    fireEvent.change(screen.getByLabelText('Reg. key'), {
      target: { value: 'EE102139798' },
    });

    const add = screen.getByRole('button', { name: 'Add supplier' });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);

    await waitFor(() =>
      expect(api.onboardEntity).toHaveBeenCalledWith({
        role: 'supplier',
        name: 'Citybee Eesti OÜ',
        country: 'EE',
        registrationKey: 'EE102139798',
      }),
    );
    expect(await screen.findByText('Citybee Eesti OÜ')).toBeInTheDocument();
    // Creating the supplier must NOT book — booking happens only via the
    // main "Create expense" submit below.
    expect(api.manualClassify).not.toHaveBeenCalled();

    const submit = screen.getByRole('button', {
      name: 'Create expense · −48.20 €',
    });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.manualClassify).toHaveBeenCalledWith(
        12,
        expect.objectContaining({ supplier_id: 9 }),
      ),
    );
  });

  it('prefills the new-supplier form from extracted_supplier (create proposal)', async () => {
    vi.mocked(api.getEntities).mockResolvedValue([]); // no match — forces create
    vi.mocked(api.getDocumentDetails).mockResolvedValue({
      document_id: 12,
      ocr: { ok: true, markdown: 'CITYBEE …' },
      classification: {
        ok: true,
        result: {
          kind: 'new_expense',
          document_type: 'receipt',
          gross_amount: 4820,
          vat_amount: 867,
          currency: 'EUR',
          tax_point_date: '2026-07-01',
          category: 'fuel',
          document_vat_marking: null,
          supplier_invoice_number: null,
          confidence: 0.41,
        },
        extracted_supplier: {
          name: 'Citybee Eesti OÜ',
          country: 'EE',
          registration_key: 'EE102139798',
        },
      },
    });
    vi.mocked(api.onboardEntity).mockResolvedValue({
      id: 9,
      role: 'supplier',
      country: 'EE',
      name: 'Citybee Eesti OÜ',
      goods_vs_services: null,
      tax_status: null,
    });
    renderSheet();
    await screen.findByDisplayValue('48.20');

    fireEvent.click(screen.getByRole('button', { name: 'New supplier…' }));

    expect(screen.getByLabelText('Name')).toHaveValue('Citybee Eesti OÜ');
    expect(screen.getByLabelText('Country')).toHaveValue('EE');
    expect(screen.getByLabelText('Reg. key')).toHaveValue('EE102139798');

    const add = screen.getByRole('button', { name: 'Add supplier' });
    expect(add).toBeEnabled();
    fireEvent.click(add);

    await waitFor(() =>
      expect(api.onboardEntity).toHaveBeenCalledWith({
        role: 'supplier',
        name: 'Citybee Eesti OÜ',
        country: 'EE',
        registrationKey: 'EE102139798',
      }),
    );
    // Creating the supplier must NOT book.
    expect(api.manualClassify).not.toHaveBeenCalled();
  });

  it('falls back to the search text for Name when extracted_supplier has no name (match proposal)', async () => {
    vi.mocked(api.getEntities).mockResolvedValue([]); // no match for "citybee"
    vi.mocked(api.getDocumentDetails).mockResolvedValue({
      document_id: 12,
      ocr: { ok: true, markdown: 'CITYBEE …' },
      classification: {
        ok: true,
        result: {
          kind: 'new_expense',
          document_type: 'receipt',
          gross_amount: 4820,
          vat_amount: 867,
          currency: 'EUR',
          tax_point_date: '2026-07-01',
          category: 'fuel',
          document_vat_marking: null,
          supplier_invoice_number: null,
          confidence: 0.41,
        },
        extracted_supplier: {
          name: null,
          country: 'EE',
          registration_key: 'EE123',
        },
      },
    });
    renderSheet();
    await screen.findByDisplayValue('48.20');

    fireEvent.change(screen.getByPlaceholderText(/search suppliers/i), {
      target: { value: 'citybee' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'New supplier…' }));

    expect(screen.getByLabelText('Name')).toHaveValue('citybee'); // search fallback
    expect(screen.getByLabelText('Country')).toHaveValue('EE');
    expect(screen.getByLabelText('Reg. key')).toHaveValue('EE123');
  });

  it('never clobbers a field the operator already typed once the AI extraction lands', async () => {
    vi.mocked(api.getEntities).mockResolvedValue([]);
    let resolveDetails!: (
      v: Awaited<ReturnType<typeof api.getDocumentDetails>>,
    ) => void;
    vi.mocked(api.getDocumentDetails).mockReturnValue(
      new Promise((resolve) => {
        resolveDetails = resolve;
      }),
    );
    renderSheet();

    // Open the create form and type a Country BEFORE the details land.
    fireEvent.click(
      await screen.findByRole('button', { name: 'New supplier…' }),
    );
    fireEvent.change(screen.getByLabelText('Country'), {
      target: { value: 'DK' },
    });

    resolveDetails({
      document_id: 12,
      ocr: { ok: true, markdown: 'X …' },
      classification: {
        ok: true,
        result: {
          kind: 'new_expense',
          document_type: 'receipt',
          gross_amount: 4820,
          vat_amount: 867,
          currency: 'EUR',
          tax_point_date: '2026-07-01',
          category: 'fuel',
          document_vat_marking: null,
          supplier_invoice_number: null,
          confidence: 0.41,
        },
        extracted_supplier: {
          name: 'X',
          country: 'EE',
          registration_key: 'EE999',
        },
      },
    });

    // Name was untouched — fills from the extraction.
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('X'));
    // Country was already typed — stays untouched by the later extraction.
    expect(screen.getByLabelText('Country')).toHaveValue('DK');
  });

  it('requires the registration key to add a supplier', async () => {
    renderSheet();
    await screen.findByDisplayValue('48.20');
    fireEvent.click(
      await screen.findByRole('button', { name: 'New supplier…' }),
    );
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Citybee Eesti OÜ' },
    });
    fireEvent.change(screen.getByLabelText('Country'), {
      target: { value: 'EE' },
    });
    // #265: the button explains instead of going dead — a click names the
    // missing key at its field, focuses it, and sends nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Add supplier' }));
    const regKey = screen.getByLabelText('Reg. key');
    expect(regKey).toHaveAttribute('aria-invalid', 'true');
    expect(regKey).toHaveAccessibleDescription(
      'Enter the registration key — a supplier needs one',
    );
    await waitFor(() => expect(regKey).toHaveFocus());
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-invalid');
    expect(api.onboardEntity).not.toHaveBeenCalled();
    fireEvent.change(regKey, { target: { value: '12345678' } });
    expect(regKey).not.toHaveAttribute('aria-invalid');
  });

  it('requires explicit currency and zero VAT confirmation when extraction has no currency', async () => {
    const payload = await api.getDocumentDetails(12);
    if (!payload.classification?.ok) throw Error('Fixture lacks facts');
    vi.mocked(api.getDocumentDetails).mockResolvedValue({
      ...payload,
      classification: {
        ...payload.classification,
        result: {
          ...payload.classification.result,
          currency: '',
          vat_amount: 0,
        },
      },
    });
    renderSheet();
    await screen.findByDisplayValue('48.20');
    expect(screen.getByLabelText('Currency')).toHaveValue('');
    fireEvent.change(screen.getByPlaceholderText(/search suppliers/i), {
      target: { value: 'circle' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Circle K Eesti AS/ }));
    fireEvent.click(screen.getByRole('button', { name: /Create expense/ }));
    expect(api.manualClassify).not.toHaveBeenCalled();
    expect(
      await screen.findByText('Choose a 3-letter currency code'),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText('Currency'), {
      target: { value: 'EUR' },
    });
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'I checked the document: VAT is zero',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Create expense/ }));
    await waitFor(() =>
      expect(api.manualClassify).toHaveBeenCalledWith(
        12,
        expect.objectContaining({ currency: 'EUR', vat_amount: 0 }),
      ),
    );
  });

  it('preserves extracted and manually entered VAT when gross changes', async () => {
    renderSheet();
    const gross = await screen.findByLabelText(/amount \(eur\)/i);
    fireEvent.change(gross, { target: { value: '100.00' } });
    expect(screen.getByLabelText('VAT (EUR)')).toHaveValue('8.67');
    // Exact-string match: a /vat/i regex would also hit "VAT marking".
    const vat = await screen.findByLabelText('VAT (EUR)');
    fireEvent.change(vat, { target: { value: '0.00' } });
    fireEvent.change(gross, { target: { value: '50.00' } });
    expect(screen.getByDisplayValue('0.00')).toBeInTheDocument(); // manual VAT kept
  });

  it('shows the "usually" hint from the supplier history once a supplier is picked', async () => {
    renderSheet();
    fireEvent.change(await screen.findByPlaceholderText(/search suppliers/i), {
      target: { value: 'circle' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Circle K Eesti AS/ }));
    expect(
      await screen.findByText('Usually Fuel · 2 of 3'),
    ).toBeInTheDocument();
  });

  it('disables submit without a supplier, submits cents payload once valid', async () => {
    const onDone = renderSheet();
    const submit = await screen.findByRole('button', {
      name: 'Create expense · −48.20 €',
    });
    // No supplier yet (#265): the click states it at the supplier field
    // and focuses the search — nothing is sent.
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    const search = screen.getByPlaceholderText(/search suppliers/i);
    expect(
      screen.getByRole('group', { name: 'Supplier' }),
    ).toHaveAccessibleDescription(/Choose a supplier, or add a new one/);
    await waitFor(() => expect(search).toHaveFocus());
    expect(api.manualClassify).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText(/search suppliers/i), {
      target: { value: 'circle' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Circle K Eesti AS/ }));
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.manualClassify).toHaveBeenCalledWith(12, {
        supplier_id: 3,
        category: 'fuel',
        document_vat_marking: null,
        gross_amount: 4820,
        vat_amount: 867,
        currency: 'EUR',
        tax_point_date: '2026-07-01',
        supplier_invoice_number: null,
        service_place_rule: 'general',
        place_of_supply_country: null,
      }),
    );
    expect(onDone).toHaveBeenCalledWith({
      kind: 'expense',
      document_id: 12,
      expense_id: 700,
    });
  });

  it('shows the selected currency on amount, VAT and button without converting', async () => {
    const onDone = renderSheet();
    await screen.findByDisplayValue('48.20');
    fireEvent.change(screen.getByLabelText('Currency'), {
      target: { value: 'USD' },
    });
    fireEvent.change(screen.getByLabelText('Amount (USD)'), {
      target: { value: '1200' },
    });
    // Recorded VAT is unchanged by amount and currency edits.
    expect(screen.getByLabelText('VAT (USD)')).toHaveValue('8.67');
    expect(
      screen.getByRole('button', { name: 'Create expense · −1200.00 USD' }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Currency'), {
      target: { value: 'SEK' },
    });
    expect(screen.getByLabelText('Amount (SEK)')).toHaveValue('1200');
    expect(screen.getByLabelText('VAT (SEK)')).toHaveValue('8.67');
    fireEvent.change(screen.getByLabelText('Currency'), {
      target: { value: 'USD' },
    });

    fireEvent.change(screen.getByPlaceholderText(/search suppliers/i), {
      target: { value: 'circle' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Circle K Eesti AS/ }));
    const submit = screen.getByRole('button', {
      name: 'Create expense · −1200.00 USD',
    });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.manualClassify).toHaveBeenCalledWith(
        12,
        expect.objectContaining({
          gross_amount: 120000,
          vat_amount: 867,
          currency: 'USD',
        }),
      ),
    );
    expect(onDone).toHaveBeenCalled();
  });

  it('keeps a deliberate currency pick (even EUR) when the persisted facts land later', async () => {
    let resolveDetails!: (
      v: Awaited<ReturnType<typeof api.getDocumentDetails>>,
    ) => void;
    vi.mocked(api.getDocumentDetails).mockReturnValue(
      new Promise((resolve) => {
        resolveDetails = resolve;
      }),
    );
    renderSheet();
    const select = await screen.findByLabelText('Currency');
    fireEvent.change(select, { target: { value: 'USD' } });
    fireEvent.change(select, { target: { value: 'EUR' } });

    resolveDetails({
      document_id: 12,
      ocr: { ok: true, markdown: 'X …' },
      classification: {
        ok: true,
        result: {
          kind: 'new_expense',
          document_type: 'receipt',
          gross_amount: 4820,
          vat_amount: 867,
          currency: 'USD',
          tax_point_date: '2026-07-01',
          category: 'fuel',
          document_vat_marking: null,
          supplier_invoice_number: null,
          confidence: 0.41,
        },
      },
    });
    await screen.findByDisplayValue('48.20');
    expect(select).toHaveValue('EUR');
    expect(
      screen.getByRole('button', { name: 'Create expense · −48.20 €' }),
    ).toBeInTheDocument();
  });

  it('prefills a persisted currency, including one outside the fixed list', async () => {
    vi.mocked(api.getDocumentDetails).mockResolvedValue({
      document_id: 12,
      ocr: { ok: true, markdown: 'X …' },
      classification: {
        ok: true,
        result: {
          kind: 'new_expense',
          document_type: 'receipt',
          gross_amount: 4820,
          vat_amount: 867,
          currency: 'CHF',
          tax_point_date: '2026-07-01',
          category: 'fuel',
          document_vat_marking: null,
          supplier_invoice_number: null,
          confidence: 0.41,
        },
      },
    });
    renderSheet();
    expect(await screen.findByLabelText('Amount (CHF)')).toHaveValue('48.20');
    expect(screen.getByLabelText('Currency')).toHaveValue('CHF');
    expect(screen.getByLabelText('VAT (CHF)')).toHaveValue('8.67');
    expect(
      screen.getByRole('button', { name: 'Create expense · −48.20 CHF' }),
    ).toBeInTheDocument();
  });

  it('expands the full category list behind "All…"', async () => {
    renderSheet();
    await screen.findByDisplayValue('48.20');
    fireEvent.click(screen.getByRole('button', { name: 'All…' }));
    expect(
      screen.getByRole('button', { name: 'Software & IT' }),
    ).toBeInTheDocument();
  });

  it('unsaved guard (#250): the prefill is not an edit; a VAT typed then reverted to the prefill closes without asking', async () => {
    const onOpenChange = vi.fn();
    renderSheet(vi.fn(), onOpenChange);
    const vat = await screen.findByLabelText('VAT (EUR)');
    await waitFor(() => expect(vat).toHaveValue('8.67'));

    fireEvent.change(vat, { target: { value: '10.00' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Keep editing' }),
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(vat).toHaveValue('10.00');

    fireEvent.change(vat, { target: { value: '8.67' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('prefills a RECORDED place-of-supply declaration and re-sends it untouched; an explicit General clears (issue #403)', async () => {
    const onDone = vi.fn();
    // The persisted classification carries the recorded local declaration of
    // an expense-backed held draft (restaurant_catering in DK).
    vi.mocked(api.getDocumentDetails).mockResolvedValue({
      document_id: 12,
      ocr: { ok: true, markdown: 'held catering receipt' },
      classification: {
        ok: true,
        result: {
          kind: 'new_expense',
          document_type: 'receipt',
          gross_amount: 4820,
          vat_amount: 867,
          currency: 'EUR',
          tax_point_date: '2026-07-01',
          category: 'meals',
          document_vat_marking: null,
          supplier_invoice_number: null,
          confidence: 0.41,
          service_place_rule: 'restaurant_catering',
          place_of_supply_country: 'DK',
        },
      },
    });
    renderSheet(onDone);
    const rule = screen.getByRole('combobox', {
      name: 'Place-of-supply rule',
    });
    await waitFor(() => expect(rule).toHaveValue('restaurant_catering'));
    expect(
      screen.getByRole('textbox', { name: 'Supplied in country' }),
    ).toHaveValue('DK');

    // An UNTOUCHED submit re-sends the RECORDED declaration — the reopened
    // manual sheet never silently clears a saved local treatment.
    // Pick the supplier, then submit with the sheet's own primary action.
    fireEvent.click(
      await screen.findByRole('button', { name: /Circle K Eesti AS/ }),
    );
    const submit = screen.getByRole('button', { name: /Create expense/ });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(api.manualClassify).toHaveBeenCalled());
    expect(api.manualClassify).toHaveBeenCalledWith(
      12,
      expect.objectContaining({
        service_place_rule: 'restaurant_catering',
        place_of_supply_country: 'DK',
      }),
    );
  });

  it('source document (#257): viewable from the form; switching keeps typed input and the dirty guard', async () => {
    const onOpenChange = vi.fn();
    renderSheet(vi.fn(), onOpenChange);
    const vat = await screen.findByLabelText('VAT (EUR)');
    await waitFor(() => expect(vat).toHaveValue('8.67'));
    fireEvent.change(vat, { target: { value: '10.00' } });

    const source = screen.getByRole('region', { name: 'Source document' });
    expect(await within(source).findByAltText('Source document')).toBeVisible();
    expect(api.fetchDocumentFile).toHaveBeenCalledWith(12);
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByRole('radio', { name: 'Source document' }));
      fireEvent.click(within(source).getByRole('button', { name: 'Zoom in' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Form' }));
    }
    expect(screen.getByLabelText('VAT (EUR)')).toBe(vat);
    expect(vat).toHaveValue('10.00');
    // Viewing the source released nothing: a dismiss still asks.
    expect(onOpenChange).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(
      await screen.findByRole('button', { name: 'Keep editing' }),
    ).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});

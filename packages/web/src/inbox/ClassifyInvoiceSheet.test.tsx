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
  getDocumentReclassify: vi.fn(),
  getEntities: vi.fn(),
  manualClassifyInvoice: vi.fn(),
  fetchDocumentFile: vi.fn(),
}));

import * as api from '../api';
import { ClassifyInvoiceSheet } from './ClassifyInvoiceSheet';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';

function renderSheet(onDone = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <ClassifyInvoiceSheet
          documentId={12}
          open
          onOpenChange={() => undefined}
          onDone={onDone}
        />
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return onDone;
}

describe('ClassifyInvoiceSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.fetchDocumentFile).mockResolvedValue({
      blob: new Blob(['x'], { type: 'image/jpeg' }),
      filename: 'invoice-2026-018.jpg',
    });
    vi.mocked(api.getDocumentReclassify).mockResolvedValue({
      document_id: 12,
      ocr: { ok: true, markdown: 'INVOICE 2026-018 …' },
      classification: {
        ok: true,
        result: {
          kind: 'outgoing_invoice',
          document_type: 'invoice',
          gross_amount: 120000,
          vat_amount: 0,
          currency: 'EUR',
          tax_point_date: '2026-07-01',
          category: '',
          document_vat_marking: null,
          supplier_invoice_number: '2026-018',
          confidence: 0.6,
        },
      },
    });
    vi.mocked(api.getEntities).mockResolvedValue([
      {
        id: 4,
        role: 'customer',
        country: 'EE',
        name: 'Nordic Consulting OÜ',
        goods_vs_services: null,
        tax_status: null,
      },
    ]);
    vi.mocked(api.manualClassifyInvoice).mockResolvedValue({
      kind: 'invoice',
      document_id: 12,
      invoice_id: 60,
    });
  });

  it('prefills amounts and the invoice number, states the outcome with +amount', async () => {
    renderSheet();
    expect(await screen.findByDisplayValue('1200.00')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2026-018')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Record invoice · +1200.00 €' }),
    ).toBeInTheDocument();
  });

  it('requires the invoice number', async () => {
    renderSheet();
    const nr = await screen.findByDisplayValue('2026-018');
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'I checked the document: VAT is zero',
      }),
    );
    fireEvent.change(nr, { target: { value: '' } });
    // Blank is not red before an attempt (#265)…
    expect(nr).not.toHaveAttribute('aria-invalid');
    fireEvent.blur(nr);
    expect(nr).not.toHaveAttribute('aria-invalid');
    // …the click says what is missing, focuses it, and sends nothing.
    fireEvent.click(
      screen.getByRole('button', { name: 'Record invoice · +1200.00 €' }),
    );
    expect(nr).toHaveAttribute('aria-invalid', 'true');
    expect(nr).toHaveAccessibleDescription('Enter the invoice number');
    await waitFor(() => expect(nr).toHaveFocus());
    expect(api.manualClassifyInvoice).not.toHaveBeenCalled();
    fireEvent.change(nr, { target: { value: '2026-019' } });
    expect(nr).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText(/Fix 1 field/)).toBeNull();
  });

  it('submits the sales_invoice payload with optional customer', async () => {
    const onDone = renderSheet();
    fireEvent.change(await screen.findByPlaceholderText(/search customers/i), {
      target: { value: 'nordic' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Nordic Consulting/ }));
    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: 'I checked the document: VAT is zero',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Record invoice · +1200.00 €' }),
    );
    await waitFor(() =>
      expect(api.manualClassifyInvoice).toHaveBeenCalledWith(12, {
        target: 'sales_invoice',
        customer_id: 4,
        invoice_number: '2026-018',
        document_vat_marking: null,
        gross_amount: 120000,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-07-01',
      }),
    );
    expect(onDone).toHaveBeenCalledWith({
      kind: 'invoice',
      document_id: 12,
      invoice_id: 60,
    });
  });

  it('requires confirmation of an extracted zero before recording it', async () => {
    renderSheet();
    const submit = await screen.findByRole('button', {
      name: 'Record invoice · +1200.00 €',
    });
    fireEvent.click(submit);
    expect(
      await screen.findByText(
        'Confirm that the document states zero VAT, or edit the VAT amount',
      ),
    ).toBeVisible();
    expect(api.manualClassifyInvoice).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'I checked the document: VAT is zero',
      }),
    );
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.manualClassifyInvoice).toHaveBeenCalledWith(
        12,
        expect.objectContaining({ vat_amount: 0 }),
      ),
    );
  });

  it('preserves an explicit EUR choice when late extraction reports USD', async () => {
    const payload = await api.getDocumentReclassify(12);
    if (!payload.classification?.ok) throw Error('Fixture lacks facts');
    const late = {
      ...payload,
      classification: {
        ...payload.classification,
        result: { ...payload.classification.result, currency: 'USD' },
      },
    };
    let resolve!: (value: typeof payload) => void;
    vi.mocked(api.getDocumentReclassify).mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    renderSheet();
    expect(screen.getByLabelText('Currency')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Currency'), {
      target: { value: 'EUR' },
    });
    resolve(late);
    await screen.findByDisplayValue('1200.00');
    expect(screen.getByLabelText('Currency')).toHaveValue('EUR');
  });

  it('source document (#257): viewable from the form while typing; the number survives switching', async () => {
    renderSheet();
    const number = await screen.findByDisplayValue('2026-018');
    fireEvent.change(number, { target: { value: '2026-019' } });
    const source = screen.getByRole('region', { name: 'Source document' });
    expect(
      await within(source).findByText('invoice-2026-018.jpg'),
    ).toBeVisible();
    expect(within(source).getByAltText('Source document')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Source document' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Form' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Source document' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Form' }));
    expect(screen.getByDisplayValue('2026-019')).toBe(number);
    expect(api.manualClassifyInvoice).not.toHaveBeenCalled();
  });
});

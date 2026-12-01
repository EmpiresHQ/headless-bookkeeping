import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (io) => ({
  ...(await io<typeof import('../api')>()),
  getExpense: vi.fn(),
  getExpenses: vi.fn(),
  getInvoices: vi.fn(),
  getEntities: vi.fn(),
  getDocuments: vi.fn(),
  listApprovals: vi.fn(),
  getCategories: vi.fn(),
  postExpense: vi.fn(),
}));
vi.mock('./taxPreview', async (io) => ({
  ...(await io<typeof import('./taxPreview')>()),
  previewTaxEntries: vi.fn(),
}));
vi.mock('./postedEntry', async (io) => ({
  ...(await io<typeof import('./postedEntry')>()),
  getPostedEntry: vi.fn(),
}));
vi.mock('../reference/queries', async (io) => ({
  ...(await io<typeof import('../reference/queries')>()),
  useAccounts: vi.fn(),
  useVatCodes: vi.fn(),
}));
vi.mock('../queries/settings', async (io) => ({
  ...(await io<typeof import('../queries/settings')>()),
  useOrganization: vi.fn(),
}));

import * as api from '../api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { ResultLogProvider } from '../lib/resultLog';
import { setToken } from '../auth';
import { previewTaxEntries } from './taxPreview';
import { getPostedEntry } from './postedEntry';
import { useAccounts, useVatCodes } from '../reference/queries';
import { useOrganization } from '../queries/settings';
import { ExpenseScreen } from './ExpenseScreen';
import { InvoiceScreen } from './InvoiceScreen';

const EXPENSE = {
  id: 12,
  document_id: null,
  supplier_id: 3,
  category: 'software',
  gross_amount: 12400,
  vat_amount: 2400,
  currency: 'EUR',
  tax_point_date: '2026-11-28',
  status: 'draft',
  supplier_invoice_number: 'A-1',
  ai_confidence: null,
  claimant_id: null,
  company_addressed_receipt: null,
  created_at: 1750830000,
  voucher_id: null as number | null,
};

const INVOICE = {
  id: 3,
  customer_id: 7,
  invoice_number: 'INV-3',
  gross_amount: 12400,
  vat_amount: 2400,
  currency: 'EUR',
  tax_point_date: '2026-11-28',
  due_date: null,
  document_id: null,
  status: 'posted',
  sent_at: null,
  supply_type: null,
  service_place_rule: 'general',
  reconciled: false,
  voucher_id: 66 as number | null,
};

const ENTRY = {
  id: 55,
  voucher_number: 'V-2026-0007',
  tax_point_date: '2026-11-28',
  posted_at: 1,
  previous_hash: null,
  reverses_id: null,
  corrects_object_type: null,
  corrects_object_id: null,
  reason: null,
  vat_decision: null,
  input_vat_entitlement_basis: null,
  input_vat_deduction_numerator: null,
  input_vat_deduction_denominator: null,
  lines: [],
};

function providers(node: React.ReactNode, entry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <ResultLogProvider>
          <MemoryRouter initialEntries={[entry]}>{node}</MemoryRouter>
        </ResultLogProvider>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
}

function mountExpense(detail: Partial<typeof EXPENSE>) {
  vi.mocked(api.getExpense).mockResolvedValue({
    ...EXPENSE,
    ...detail,
  } as never);
  providers(
    <Routes>
      <Route path="/books/expenses/:id" element={<ExpenseScreen />} />
    </Routes>,
    '/books/expenses/12',
  );
}

function mountInvoice(inv: Partial<typeof INVOICE>) {
  vi.mocked(api.getInvoices).mockResolvedValue([
    { ...INVOICE, ...inv },
  ] as never);
  providers(
    <Routes>
      <Route path="/books/invoices/:id" element={<InvoiceScreen />} />
    </Routes>,
    '/books/invoices/3',
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  setToken('tok');
  vi.mocked(api.getExpenses).mockResolvedValue([] as never);
  vi.mocked(api.getEntities).mockResolvedValue([] as never);
  vi.mocked(api.getDocuments).mockResolvedValue([] as never);
  vi.mocked(api.listApprovals).mockResolvedValue([] as never);
  vi.mocked(api.getCategories).mockResolvedValue([] as never);
  vi.mocked(useAccounts).mockReturnValue({ data: [], isError: false } as never);
  vi.mocked(useVatCodes).mockReturnValue({ data: undefined } as never);
  vi.mocked(useOrganization).mockReturnValue({
    data: { base_currency: 'EUR' },
  } as never);
  vi.mocked(getPostedEntry).mockResolvedValue(ENTRY as never);
  // The explicit preview action RESOLVES a real projection: a vi.fn() that
  // returns undefined would reject the component's `.then` unhandled.
  vi.mocked(previewTaxEntries).mockResolvedValue({
    status: 'projected',
    object: { type: 'expense', id: 12, status: 'draft' },
    provisional: true,
    notice: 'Projection of the saved facts.',
    facts_fingerprint: 'a'.repeat(64),
    assumptions: [],
    tax_point_date: '2026-11-28',
    lines: [],
    measured_basis: { country: 'EE', base_currency: 'EUR' },
    bank_settlement: null,
    fx: null,
  });
});

describe('Entries section wiring', () => {
  it('a draft expense offers the explicit action and previews on click only', async () => {
    mountExpense({});
    expect(
      await screen.findByRole('heading', { level: 1 }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Preview entries' }),
    ).toBeInTheDocument();
    expect(previewTaxEntries).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    await waitFor(() =>
      expect(previewTaxEntries).toHaveBeenCalledWith('expense', 12),
    );
    // The projection renders (no unhandled rejection from a bare vi.fn()).
    expect(await screen.findByText('projected')).toBeInTheDocument();
    // A projection is a read: posting stays a separate deliberate action.
    expect(vi.mocked(api.postExpense)).not.toHaveBeenCalled();
  });

  it('a posted expense reads the entry its voucher_id names', async () => {
    mountExpense({ status: 'posted', voucher_id: 55 });
    expect(await screen.findByText('Posted entry')).toBeInTheDocument();
    expect(await screen.findByText('V-2026-0007')).toBeInTheDocument();
    expect(getPostedEntry).toHaveBeenCalledWith(55);
    expect(previewTaxEntries).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: /Preview entries/ }),
    ).toBeNull();
  });

  it('a posted invoice reads its own posted entry, never a preview', async () => {
    mountInvoice({});
    expect(await screen.findByText('Posted entry')).toBeInTheDocument();
    expect(await screen.findByText('V-2026-0007')).toBeInTheDocument();
    expect(getPostedEntry).toHaveBeenCalledWith(66);
    expect(previewTaxEntries).not.toHaveBeenCalled();
  });
});

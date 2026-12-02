import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (io) => ({
  ...(await io<typeof import('../api')>()),
  getEntity: vi.fn(),
  getExpenses: vi.fn(),
  getInvoices: vi.fn(),
}));
import {
  getEntity,
  getExpenses,
  getInvoices,
  type Entity,
  type Expense,
} from '../api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { EntityScreen } from './EntityScreen';

const SUPPLIER: Entity = {
  id: 3,
  role: 'supplier',
  country: 'EE',
  name: 'Circle K Eesti AS',
  goods_vs_services: 'goods',
  tax_status: 'taxable_business',
  identifiers: [],
};

const expense = (over: Partial<Expense> = {}): Expense => ({
  id: 1,
  supplier_id: 3,
  category: 'fuel',
  gross_amount: 4820,
  vat_amount: 869,
  currency: 'EUR',
  tax_point_date: '2026-06-10',
  status: 'posted',
  reconciled: false,
  supplier_invoice_number: null,
  ...over,
});

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <MemoryRouter initialEntries={['/settings/entities/3']}>
          <Routes>
            <Route path="/settings/entities/:id" element={<EntityScreen />} />
          </Routes>
        </MemoryRouter>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEntity).mockResolvedValue(SUPPLIER);
  vi.mocked(getInvoices).mockResolvedValue([]);
});

describe('Counterparty bookings total', () => {
  it('renders one figure per currency with effective amounts, skipping cancelled and drafts', async () => {
    vi.mocked(getExpenses).mockResolvedValue([
      expense({ id: 1, gross_amount: 4820 }),
      // Credited: the live figure is the effective amount.
      expense({ id: 2, gross_amount: 9999, effective_gross_amount: 5000 }),
      expense({ id: 3, gross_amount: 3000, currency: 'USD' }),
      expense({ id: 4, gross_amount: 70000, cancelled: true }),
      expense({ id: 5, gross_amount: 1000, status: 'draft' }),
    ]);
    mount();

    // 4820 + 5000 = 9820 EUR; 3000 USD is its own figure.
    expect(await screen.findByText('−98.20 €')).toBeInTheDocument();
    expect(screen.getByText('−30.00 USD')).toBeInTheDocument();
    // No single combined cross-currency figure exists to read.
    expect(screen.queryByText(/−128\.20/)).toBeNull();
    // The count states its basis honestly.
    expect(
      screen.getByRole('link', { name: /Expenses · 3/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Posted and pending — drafts not counted'),
    ).toBeInTheDocument();
  });
});

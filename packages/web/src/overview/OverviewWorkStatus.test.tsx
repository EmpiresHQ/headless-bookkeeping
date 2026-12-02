import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { OverviewWorkStatus } from './OverviewWorkStatus';
import * as api from '../api';
vi.mock('../api', async (load) => ({
  ...(await load<typeof import('../api')>()),
  listBankStatements: vi.fn(),
  listBankTransactions: vi.fn(),
  getReconciliationStatus: vi.fn(),
  getReportingPeriods: vi.fn(),
}));
function view() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter>
        <OverviewWorkStatus />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listBankStatements).mockResolvedValue([
    { id: 1, start_date: '2026-11-01', end_date: '2026-11-30', uploaded_at: 2 },
    { id: 2, start_date: '2026-11-01', end_date: '2026-11-30', uploaded_at: 1 },
  ]);
  vi.mocked(api.listBankTransactions).mockResolvedValue([
    {
      id: 42,
      transaction_date: '2026-11-05',
      description: null,
      amount: -100,
      currency: 'EUR',
      counterparty_iban: null,
      counterparty_descriptor: null,
      reference: null,
      status: 'open',
    },
  ]);
  vi.mocked(api.getReconciliationStatus).mockResolvedValue([]);
  vi.mocked(api.getReportingPeriods).mockResolvedValue([
    {
      id: 3,
      name: '2026-11',
      start_date: '2026-11-01',
      end_date: '2026-11-30',
      status: 'open',
      filed_at: null,
    },
  ]);
});
it('shows unmatched counts per import without double-counting a shared movement as one total', async () => {
  view();
  await waitFor(() =>
    expect(screen.getAllByText('1 unmatched')).toHaveLength(2),
  );
  expect(screen.queryByText('2 unmatched')).not.toBeInTheDocument();
  expect(
    screen.getByRole('link', { name: /2026-11 Not filed/ }),
  ).toHaveAttribute('href', '/reports/periods/3');
});
it('does not turn a failed reconciliation into zero and keeps periods usable', async () => {
  vi.mocked(api.getReconciliationStatus).mockRejectedValue(
    new Error('offline'),
  );
  view();
  await waitFor(() =>
    expect(screen.getAllByText('Status unavailable')).toHaveLength(2),
  );
  expect(screen.queryByText('0 unmatched')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', {
      name: 'Retry reconciliation for statement 1',
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('link', { name: /2026-11 Not filed/ }),
  ).toBeInTheDocument();
});

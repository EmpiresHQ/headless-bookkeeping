import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../reference/api', async (io) => ({
  ...(await io<typeof import('../reference/api')>()),
  getAccounts: vi.fn(),
  getAccount: vi.fn(),
}));
import { getAccount, getAccounts, type Account } from '../reference/api';
import { HttpError } from '../auth';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { AccountScreen } from './AccountScreen';
import { AccountsScreen } from './AccountsScreen';

const account = (id: number, over: Partial<Account> = {}): Account => ({
  id,
  code: `ACC_${String(id).padStart(2, '0')}`,
  name: `Account ${id}`,
  type: 'expense',
  currency: null,
  parent_id: null,
  is_system: true,
  ...over,
});

const many = (count: number, over: Partial<Account> = {}) =>
  Array.from({ length: count }, (_, i) => account(i + 1, over));

function mount(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/settings/accounts', element: <AccountsScreen /> },
      { path: '/settings/accounts/:code', element: <AccountScreen /> },
      { path: '/books', element: <div>BOOKS</div> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={qc}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <RouterProvider router={router} />
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AccountsScreen', () => {
  it('lists the stored metadata only — no balance, activity, numbering or CRUD', async () => {
    vi.mocked(getAccounts).mockResolvedValue([
      account(1, {
        code: 'VAT_PAYABLE',
        name: 'VAT payable',
        type: 'liability',
      }),
      account(2, {
        code: 'EXPENSE_SOFTWARE',
        name: 'Software',
        type: 'expense',
        currency: 'USD',
        is_system: false,
      }),
    ]);
    mount('/settings/accounts');

    expect(
      await screen.findByRole('heading', { name: 'Accounts' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Showing 1–2 of 2 accounts')).toBeVisible();
    expect(screen.getByText('VAT_PAYABLE')).toBeVisible();
    expect(screen.getByText('Software')).toBeVisible();
    expect(screen.getByText('USD')).toBeVisible();
    expect(screen.getByText('System-managed')).toBeVisible();
    // Read-only reference: none of these exist in the API.
    expect(
      screen.queryByText(/balance|turnover|postings|activity/i),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /new|create|edit|add/i }),
    ).toBeNull();
    expect(screen.getByRole('link', { name: /VAT_PAYABLE/ })).toHaveAttribute(
      'href',
      '/settings/accounts/VAT_PAYABLE',
    );
  });

  it('filters by type and search, and pages the result', async () => {
    vi.mocked(getAccounts).mockResolvedValue([
      ...many(12, { type: 'expense' }),
      account(99, {
        code: 'CASH',
        name: 'Cash',
        type: 'asset',
      }),
    ]);
    mount('/settings/accounts');

    expect(
      await screen.findByText('Showing 1–10 of 13 accounts'),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Next ›' }));
    expect(
      await screen.findByText('Showing 11–13 of 13 accounts'),
    ).toBeVisible();

    // A search restriction returns to page 1 in the same write.
    await userEvent.type(
      screen.getByRole('searchbox', { name: 'Search accounts' }),
      'cash',
    );
    expect(await screen.findByText('Showing 1–1 of 1 accounts')).toBeVisible();
    expect(screen.getByText('Cash')).toBeVisible();

    // Type filter narrows independently.
    await userEvent.clear(
      screen.getByRole('searchbox', { name: 'Search accounts' }),
    );
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'asset');
    expect(await screen.findByText('Showing 1–1 of 1 accounts')).toBeVisible();
    expect(screen.queryByText('Account 1')).toBeNull();
  });

  it('keeps loading, failure and empty states honest', async () => {
    let resolve!: (rows: Account[]) => void;
    vi.mocked(getAccounts).mockReturnValue(
      new Promise<Account[]>((r) => {
        resolve = r;
      }),
    );
    mount('/settings/accounts');
    expect(
      document.querySelectorAll('[data-testid="skeleton-row"]').length,
    ).toBeGreaterThan(0);
    resolve([]);
    expect(await screen.findByText('No accounts yet')).toBeVisible();
  });

  it('a failed read is stated with a retry, not as an empty chart', async () => {
    vi.mocked(getAccounts).mockRejectedValue(new Error('500 upstream'));
    mount('/settings/accounts');
    expect(await screen.findByText('500 upstream')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('No accounts yet')).toBeNull();
  });
});

describe('AccountScreen', () => {
  it('shows the account’s actual metadata and a way back', async () => {
    vi.mocked(getAccount).mockResolvedValue(
      account(1, {
        code: 'EXPENSE_SOFTWARE',
        name: 'Software',
        type: 'expense',
        currency: 'USD',
      }),
    );
    mount('/settings/accounts/EXPENSE_SOFTWARE');

    const h1 = await screen.findByRole('heading', {
      level: 1,
      name: /Account EXPENSE_SOFTWARE/,
    });
    expect(h1).toHaveAttribute('data-screen-title');
    // The name appears as the title AND as its metadata row.
    expect((await screen.findAllByText('Software')).length).toBe(2);
    expect(screen.getByText('Currency')).toBeInTheDocument();
    expect(screen.getByText('USD')).toBeInTheDocument();
    // Chip in the header and its metadata row: both are the stored flag.
    expect(screen.getAllByText('System-managed').length).toBe(2);
    expect(getAccount).toHaveBeenCalledWith('EXPENSE_SOFTWARE');
    expect(screen.getByRole('link', { name: '‹ Back' })).toHaveAttribute(
      'href',
      '/settings/accounts',
    );
    // No invented ledger facts: those exist only in the honest note that they
    // are separate reports, never as a fabricated figure.
    expect(screen.queryByText(/^Balance$|^Turnover$|^Postings$/)).toBeNull();
    expect(screen.queryByText(/^0\.00 €$/)).toBeNull();
  });

  it('uses the route parameter as already decoded (no double decoding)', async () => {
    vi.mocked(getAccount).mockResolvedValue(
      account(9, { code: 'EXPENSE_5%', name: 'Percent-named account' }),
    );
    mount('/settings/accounts/EXPENSE_5%25');
    await screen.findByRole('heading', { level: 1, name: /EXPENSE_5%/ });
    expect(getAccount).toHaveBeenCalledWith('EXPENSE_5%');
  });

  it('a missing account is said plainly, not shown as an empty card', async () => {
    vi.mocked(getAccount).mockRejectedValue(
      new HttpError(404, "Account 'NOPE' not found"),
    );
    mount('/settings/accounts/NOPE');
    expect(
      await screen.findByText('This account does not exist'),
    ).toBeVisible();
  });
});

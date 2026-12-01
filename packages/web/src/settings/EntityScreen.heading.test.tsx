import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, RouterProvider, createBrowserRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (io) => ({
  ...(await io<typeof import('../api')>()),
  getEntity: vi.fn(),
  getExpenses: vi.fn(),
  getInvoices: vi.fn(),
}));
import { getEntity, getExpenses, getInvoices, type Entity } from '../api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { resetScreenEntries } from '../lib/screenEntry';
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

function renderAt(path: string, fromList = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  window.history.replaceState(null, '', path);
  const router = createBrowserRouter([
    {
      path: '/settings/entities',
      element: fromList ? (
        <Link to="/settings/entities/3">open 3</Link>
      ) : (
        <div>LIST</div>
      ),
    },
    { path: '/settings/entities/:id', element: <EntityScreen /> },
  ]);
  render(
    <QueryClientProvider client={client}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <RouterProvider router={router} />
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return router;
}

const h1 = () =>
  screen.getByRole('heading', { level: 1, name: 'Counterparty' });

beforeEach(() => {
  vi.clearAllMocks();
  resetScreenEntries();
  // jsdom has no layout/scroll; screen-entry asserts placement, not pixels.
  window.scrollTo = vi.fn() as never;
  vi.mocked(getExpenses).mockResolvedValue([]);
  vi.mocked(getInvoices).mockResolvedValue([]);
});

describe('Counterparty detail page heading', () => {
  it('has one page h1 through loading and detail, and focuses it on entry', async () => {
    let resolve!: (e: Entity) => void;
    vi.mocked(getEntity).mockReturnValue(
      new Promise<Entity>((r) => {
        resolve = r;
      }),
    );
    renderAt('/settings/entities', true);
    await userEvent.click(screen.getByRole('link', { name: 'open 3' }));

    // The loading state already has the page h1 (not just the name).
    expect(h1()).toBeInTheDocument();
    expect(h1()).toHaveAttribute('data-screen-title');

    resolve(SUPPLIER);
    expect(await screen.findByText('Circle K Eesti AS')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    await waitFor(() => expect(h1()).toHaveFocus());
  });

  it('keeps the page h1 when the read fails', async () => {
    vi.mocked(getEntity).mockRejectedValue(new Error('boom'));
    renderAt('/settings/entities/3');

    expect(await screen.findByText('boom')).toBeInTheDocument();
    expect(h1()).toBeInTheDocument();
    expect(h1()).toHaveAttribute('data-screen-title');
  });

  it('keeps the page h1 for an invalid id, without fetching', async () => {
    renderAt('/settings/entities/banana');
    expect(h1()).toBeInTheDocument();
    expect(getEntity).not.toHaveBeenCalled();
    expect(
      screen.getByText('This counterparty does not exist'),
    ).toBeInTheDocument();
  });
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (io) => ({
  ...(await io<typeof import('../api')>()),
  getEntities: vi.fn(),
  onboardEntity: vi.fn(),
}));
import { getEntities, type Entity } from '../api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { EntitiesScreen } from './EntitiesScreen';

const entity = (id: number, over: Partial<Entity> = {}): Entity => ({
  id,
  role: 'supplier',
  country: 'EE',
  name: `Supplier ${String(id).padStart(2, '0')}`,
  goods_vs_services: null,
  tax_status: null,
  ...over,
});

const many = (count: number, over: Partial<Entity> = {}) =>
  Array.from({ length: count }, (_, i) => entity(i + 1, over));

function mount(
  initial:
    | string
    | { pathname: string; state?: unknown } = '/settings/entities',
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      { path: '/settings/entities', element: <EntitiesScreen /> },
      { path: '/settings/entities/:id', element: <div>DETAIL</div> },
    ],
    { initialEntries: [initial] },
  );
  render(
    <QueryClientProvider client={client}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <RouterProvider router={router} />
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return router;
}

const rowLinks = () =>
  screen
    .getAllByRole('link')
    .filter((a) =>
      /^\/settings\/entities\/\d+$/.test(a.getAttribute('href') ?? ''),
    );

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Counterparties directory paging', () => {
  it('pages 10 at a time and keeps a filter+page entry when Back returns to it', async () => {
    vi.mocked(getEntities).mockResolvedValue(many(26));
    const router = mount('/settings/entities?seg=suppliers');

    expect(
      await screen.findByText('Showing 1–10 of 26 counterparties'),
    ).toBeInTheDocument();
    expect(rowLinks()).toHaveLength(10);

    await userEvent.click(screen.getByRole('button', { name: 'Next ›' }));
    expect(
      await screen.findByText('Showing 11–20 of 26 counterparties'),
    ).toBeInTheDocument();
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();

    // Another restriction on another page (a new entry)…
    await act(async () => {
      await router.navigate('/settings/entities?seg=customers&page=2');
    });
    // …then Back: the earlier entry's page is the browser's answer.
    await act(async () => {
      await router.navigate(-1);
    });
    expect(
      await screen.findByText('Showing 11–20 of 26 counterparties'),
    ).toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).get('page')).toBe(
      '2',
    );
  });

  it('does not clamp a deep page while the read is still loading', async () => {
    let resolve!: (rows: Entity[]) => void;
    vi.mocked(getEntities).mockReturnValue(
      new Promise<Entity[]>((r) => {
        resolve = r;
      }),
    );
    const router = mount('/settings/entities?page=3');
    // Pending: nothing is known about the total, so the URL is untouched.
    await waitFor(() => expect(getEntities).toHaveBeenCalled());
    expect(new URLSearchParams(router.state.location.search).get('page')).toBe(
      '3',
    );

    resolve(many(30));
    expect(
      await screen.findByText('Showing 21–30 of 30 counterparties'),
    ).toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).get('page')).toBe(
      '3',
    );
  });

  it('returns to page 1 in the same write when a filter changes', async () => {
    vi.mocked(getEntities).mockResolvedValue(many(26));
    const router = mount('/settings/entities?seg=suppliers&page=2');
    await screen.findByText('Showing 11–20 of 26 counterparties');

    await userEvent.click(screen.getByRole('radio', { name: 'Customers' }));
    await waitFor(() =>
      expect(
        new URLSearchParams(router.state.location.search).has('page'),
      ).toBe(false),
    );
    expect(await screen.findByText('Nothing matches')).toBeInTheDocument();

    // Page size is a restriction too.
    await userEvent.click(screen.getByRole('radio', { name: 'Suppliers' }));
    await screen.findByText('Showing 1–10 of 26 counterparties');
    await userEvent.click(screen.getByRole('button', { name: 'Next ›' }));
    await screen.findByText('Showing 11–20 of 26 counterparties');
    await userEvent.selectOptions(screen.getByLabelText('Rows'), '25');
    await waitFor(() =>
      expect(
        screen.getByText('Showing 1–25 of 26 counterparties'),
      ).toBeInTheDocument(),
    );
    expect(new URLSearchParams(router.state.location.search).has('page')).toBe(
      false,
    );
  });

  it("keeps the entry's own history state through filter, size and page writes", async () => {
    vi.mocked(getEntities).mockResolvedValue(many(26));
    const router = mount({
      pathname: '/settings/entities',
      state: { origin: 'period-7' },
    });
    await screen.findByText('Showing 1–10 of 26 counterparties');

    await userEvent.type(
      screen.getByRole('searchbox', { name: 'Search counterparties' }),
      'supplier',
    );
    await waitFor(() =>
      expect(router.state.location.state).toEqual({ origin: 'period-7' }),
    );

    await userEvent.selectOptions(screen.getByLabelText('Rows'), '25');
    await waitFor(() =>
      expect(router.state.location.state).toEqual({ origin: 'period-7' }),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Next ›' }));
    await waitFor(() =>
      expect(router.state.location.state).toEqual({ origin: 'period-7' }),
    );
  });

  it('shows a stored registration key only when the read supplies it', async () => {
    vi.mocked(getEntities).mockResolvedValue([
      entity(1, {
        name: 'Circle K Eesti AS',
        identifiers: [
          {
            id: 9,
            entity_id: 1,
            kind: 'registration_key',
            value: 'EE100511246',
            confirmed: true,
          },
        ],
      }),
      entity(2, { name: 'Acme Oy', country: 'FI' }),
    ]);
    mount();

    const withKey = await screen.findByRole('link', { name: /EE100511246/ });
    expect(withKey).toHaveAttribute('href', '/settings/entities/1');
    const acmeRow = screen.getByRole('link', { name: /Acme Oy/ });
    expect(within(acmeRow).getByText('FI')).toBeInTheDocument();
    expect(acmeRow).not.toHaveTextContent('EE');
  });

  it('clamps an oversized name to two lines while keeping the full value', async () => {
    const longName =
      'Very Long Counterparty Trading and Logistics Company Name OÜ';
    vi.mocked(getEntities).mockResolvedValue([entity(1, { name: longName })]);
    mount();

    const name = await screen.findByText(longName);
    expect(name).toHaveClass('line-clamp-2');
    expect(name).toHaveAttribute('title', longName);
  });
});

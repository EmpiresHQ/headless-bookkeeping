import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../reference/api', async (io) => ({
  ...(await io<typeof import('../reference/api')>()),
  getVatCodes: vi.fn(),
}));
import {
  getVatCodes,
  todayIso,
  type VatCodeEntry,
  type VatCodesResponse,
} from '../reference/api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { VatCodesScreen } from './VatCodesScreen';

const entry = (over: Partial<VatCodeEntry> = {}): VatCodeEntry => ({
  code: 'EE_OUTPUT_24',
  label: 'Standard-rated domestic sale',
  direction: 'output',
  purpose: 'A domestic supply at the standard rate in force at the tax point.',
  lifecycle: 'current',
  owner: 'plugin',
  rate: { value: 0.24, basis: 'dated' },
  return_rows: {
    outputBaseRow: 1,
    outputSubRow: null,
    acquisitionRow: null,
    vdCode: null,
    review: null,
  },
  ...over,
});

const response = (over: Partial<VatCodesResponse> = {}): VatCodesResponse => ({
  plugin: {
    id: 'EE',
    jurisdiction: 'EE',
    statutory: true,
    note: null,
    capabilities: {
      oss: false,
      limitations: [
        'The One Stop Shop (Union scheme) is not implemented: no OSS code, treatment or return is produced.',
      ],
    },
  },
  as_of: '2026-12-01',
  codes: [entry()],
  ...over,
});

function mount(path = '/settings/vat-codes') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [{ path: '/settings/vat-codes', element: <VatCodesScreen /> }],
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

describe('VatCodesScreen', () => {
  it('defaults to today and shows the ANSWER’s date, rate basis and limitation', async () => {
    vi.mocked(getVatCodes).mockResolvedValue(response());
    mount();

    expect(
      await screen.findByRole('heading', { name: 'VAT codes' }),
    ).toBeInTheDocument();
    expect(getVatCodes).toHaveBeenCalledWith(todayIso());
    // The label is the answer's as_of, not a client-formatted request echo.
    expect(await screen.findByText(/Rates for 1 Dec 2026/)).toBeVisible();
    expect(screen.getByText('24%')).toBeVisible();
    expect(screen.getByText('dated')).toBeVisible();
    // The plugin's own limitation is shown ONCE — no duplicated OSS row and
    // no client EU list or rate math.
    expect(
      screen.getAllByText(/One Stop Shop \(Union scheme\) is not implemented/),
    ).toHaveLength(1);
    expect(
      screen.queryByText('One Stop Shop (OSS): not supported.'),
    ).toBeNull();
    // Read-only reference: no choice/creation control.
    expect(
      screen.queryByRole('button', { name: /create|edit|add/i }),
    ).toBeNull();
  });

  it('a new date is a NEW read — old rates are never kept under a new date label', async () => {
    vi.mocked(getVatCodes).mockImplementation(async (on?: string) =>
      on === '2024-06-01'
        ? response({
            as_of: '2024-06-01',
            codes: [entry({ rate: { value: 0.22, basis: 'dated' } })],
          })
        : response(),
    );
    const router = mount();

    expect(await screen.findByText('24%')).toBeVisible();
    await act(async () => {
      await router.navigate('/settings/vat-codes?on=2024-06-01');
    });

    expect(await screen.findByText('22%')).toBeVisible();
    expect(screen.queryByText('24%')).toBeNull();
    expect(screen.getByText(/Rates for 1 Jun 2024/)).toBeVisible();
    expect(getVatCodes).toHaveBeenCalledWith('2024-06-01');
    // The date control reflects the URL that produced these rates.
    expect(screen.getByLabelText('Rates on')).toHaveValue('2024-06-01');
  });

  it('a pending date change shows loading — not the previous rates', async () => {
    let resolve!: (body: VatCodesResponse) => void;
    vi.mocked(getVatCodes)
      .mockResolvedValueOnce(
        response({ codes: [entry({ rate: { value: 0.24, basis: 'dated' } })] }),
      )
      .mockReturnValueOnce(
        new Promise<VatCodesResponse>((r) => {
          resolve = r;
        }) as never,
      );
    const router = mount();
    expect(await screen.findByText('24%')).toBeVisible();

    await act(async () => {
      await router.navigate('/settings/vat-codes?on=2025-08-01');
    });
    await screen.findByText(/Loading the codes for 1 Aug 2025/);
    // The old figures are GONE: no stale rate under the new date.
    expect(screen.queryByText('24%')).toBeNull();
    expect(screen.queryByText(/Rates for 1 Dec 2026/)).toBeNull();

    resolve(response({ as_of: '2025-08-01' }));
    expect(await screen.findByText(/Rates for 1 Aug 2025/)).toBeVisible();
  });

  it('keeps legacy and kernel-owned codes discoverable and visibly distinct', async () => {
    vi.mocked(getVatCodes).mockResolvedValue(
      response({
        codes: [
          entry({
            code: 'EE_REVERSE_CHARGE',
            label: 'Reverse-charged acquisition (origin not recorded)',
            lifecycle: 'legacy',
            direction: 'reverse_charge',
          }),
          entry({
            code: 'NULL_STANDARD',
            label: 'Not subject to VAT reporting',
            owner: 'kernel',
            direction: 'none',
            rate: { value: 0, basis: 'static' },
            return_rows: {
              outputBaseRow: null,
              outputSubRow: null,
              acquisitionRow: null,
              vdCode: null,
              review: null,
            },
          }),
        ],
        plugin: {
          id: 'EE',
          jurisdiction: 'EE',
          statutory: true,
          note: null,
          capabilities: { oss: false, limitations: [] },
        },
      }),
    );
    mount();

    expect(
      await screen.findByText(/legacy — kept for existing documents/),
    ).toBeVisible();
    expect(screen.getByText('kernel sentinel')).toBeVisible();
    // Both stay discoverable without a filter.
    expect(screen.getByText('EE_REVERSE_CHARGE')).toBeVisible();
    expect(screen.getByText('NULL_STANDARD')).toBeVisible();
  });

  it('expands a code by keyboard to its purpose and return facts', async () => {
    vi.mocked(getVatCodes).mockResolvedValue(response({ codes: [entry()] }));
    mount();

    const toggle = await screen.findByRole('button', {
      name: /EE_OUTPUT_24/,
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    toggle.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() =>
      expect(toggle).toHaveAttribute('aria-expanded', 'true'),
    );
    expect(
      screen.getByText(/A domestic supply at the standard rate/),
    ).toBeVisible();
    expect(screen.getByText('Output base row')).toBeVisible();
    expect(
      screen.getByText(/Dated — the rate in force on this day/),
    ).toBeVisible();
  });

  it('the neutral fallback is declared as such, from the response alone', async () => {
    vi.mocked(getVatCodes).mockResolvedValue(
      response({
        plugin: {
          id: 'null',
          jurisdiction: null,
          statutory: false,
          note: 'Neutral fallback — no country-specific VAT plugin is active.',
          capabilities: {
            oss: false,
            limitations: [
              'Neutral fallback: no country-specific VAT rules are implemented.',
            ],
          },
        },
      }),
    );
    mount();

    expect(
      await screen.findByText(
        'Neutral fallback — not a jurisdiction implementation',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(/no country-specific VAT plugin is active/),
    ).toBeVisible();
    expect(screen.queryByText(/ireland|irish/i)).toBeNull();
  });

  it('states a failed read with a retry, never an empty directory', async () => {
    vi.mocked(getVatCodes).mockRejectedValue(new Error('503 unavailable'));
    mount();
    expect(await screen.findByText('503 unavailable')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('No codes match')).toBeNull();
  });

  it('filters by direction and searches without inventing a code', async () => {
    vi.mocked(getVatCodes).mockResolvedValue(
      response({
        codes: [
          entry(),
          entry({
            code: 'EE_INPUT_24',
            label: 'Standard-rated domestic purchase',
            direction: 'input',
          }),
        ],
      }),
    );
    mount();
    await screen.findByText('EE_INPUT_24');

    await userEvent.selectOptions(screen.getByLabelText('Direction'), 'input');
    expect(await screen.findByText('EE_INPUT_24')).toBeVisible();
    expect(screen.queryByText('EE_OUTPUT_24')).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText('Direction'), 'all');
    await userEvent.type(
      screen.getByRole('searchbox', { name: 'Search VAT codes' }),
      'zzz',
    );
    expect(await screen.findByText('No codes match')).toBeVisible();
    // The result header never claims a 1–0 range.
    expect(screen.getByText(/Rates for .* · no codes match/)).toBeVisible();
    expect(screen.queryByText(/showing 1–0/)).toBeNull();
  });

  it('states OSS unsupported once, even without a limitation line', async () => {
    vi.mocked(getVatCodes).mockResolvedValue(
      response({
        plugin: {
          id: 'EE',
          jurisdiction: 'EE',
          statutory: true,
          note: null,
          capabilities: { oss: false, limitations: [] },
        },
      }),
    );
    mount();
    expect(
      await screen.findByText('One Stop Shop (OSS): not supported.'),
    ).toBeVisible();
    expect(screen.queryByText(/One Stop Shop \(Union scheme\)/)).toBeNull();
  });
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  Link,
  MemoryRouter,
  Route,
  Routes,
  RouterProvider,
  createBrowserRouter,
} from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (io) => ({
  ...(await io<typeof import('../api')>()),
  getReportingPeriods: vi.fn(),
  getKmd: vi.fn(),
  getSubmissionState: vi.fn(),
  getExpenses: vi.fn(),
  getInvoices: vi.fn(),
  getEntities: vi.fn(),
  getPeriodWarnings: vi.fn(),
}));
import {
  getEntities,
  getExpenses,
  getInvoices,
  getKmd,
  getPeriodWarnings,
  getReportingPeriods,
  getSubmissionState,
  type ReportingPeriod,
} from '../api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { resetScreenEntries } from '../lib/screenEntry';
import { PeriodScreen } from './PeriodScreen';
import { ReportsScreen } from './ReportsScreen';

const LONG_NAME = '2026-07 — July monthly VAT period, revised after review';
const OPEN: ReportingPeriod = {
  id: 7,
  name: LONG_NAME,
  start_date: '2026-07-01',
  end_date: '2026-07-31',
  status: 'open',
  filed_at: null,
};

function wrap(ui: React.ReactNode, entry = '/reports', client?: QueryClient) {
  const qc =
    client ??
    new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <MemoryRouter initialEntries={[entry]}>{ui}</MemoryRouter>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
}

const reportsRoute = (
  <Routes>
    <Route path="/reports" element={<ReportsScreen />} />
  </Routes>
);

beforeEach(() => {
  vi.clearAllMocks();
  resetScreenEntries();
  window.scrollTo = vi.fn() as never;
  vi.mocked(getReportingPeriods).mockResolvedValue([OPEN]);
  vi.mocked(getExpenses).mockResolvedValue([]);
  vi.mocked(getInvoices).mockResolvedValue([]);
  vi.mocked(getEntities).mockResolvedValue([]);
  vi.mocked(getPeriodWarnings).mockResolvedValue([]);
  vi.mocked(getSubmissionState).mockResolvedValue({
    status: 'not_started',
    lastExternalRef: null,
    submissionCount: 0,
    history: [],
  } as never);
});

describe('Reports chrome', () => {
  it('shows a loaded declaration as a live figure in the quiet card', async () => {
    vi.mocked(getKmd).mockResolvedValue({
      reporting_period_id: 7,
      period_name: LONG_NAME,
      start_date: '2026-07-01',
      end_date: '2026-07-31',
      row1_base_24: 0,
      row2_base_reduced: 0,
      row3_base_zero: 0,
      row4_output_vat: 0,
      row5_input_vat: 0,
      row6_intra_eu_acquisition: 0,
      row7_other_acquisition: 0,
      net_vat_due: 62407,
      vd_intra_eu_services: 0,
      review_flags: [],
    } as never);
    wrap(reportsRoute);

    expect(await screen.findByText('Current period')).toBeInTheDocument();
    expect(await screen.findByText(/VAT to pay so far/)).toBeInTheDocument();
    expect(screen.getByText(/624\.07 €/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(
      screen.getByRole('link', { name: new RegExp(LONG_NAME) }),
    ).toHaveAttribute('href', '/reports/periods/7');
  });

  it('says the declaration is loading rather than inventing a figure', async () => {
    // The declaration has not answered: no net figure may be claimed.
    vi.mocked(getKmd).mockReturnValue(new Promise(() => undefined) as never);
    wrap(reportsRoute);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Reports' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Current period')).toBeInTheDocument();
    expect(screen.getByText('open')).toBeInTheDocument();
    expect(screen.getByText('Loading the declaration…')).toBeInTheDocument();
    expect(screen.queryByText(/0\.00 €/)).toBeNull();
    expect(screen.queryByText(/so far/)).toBeNull();
  });

  it('states an unavailable declaration and offers Retry — never a zero', async () => {
    vi.mocked(getKmd).mockRejectedValue(new Error('503 offline'));
    wrap(reportsRoute);

    expect(
      await screen.findByText('The live declaration could not be loaded.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/0\.00 €/)).toBeNull();
    expect(screen.queryByText(/so far/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('marks a cached figure that could not be refreshed as not live', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    vi.mocked(getKmd).mockResolvedValueOnce({
      reporting_period_id: 7,
      period_name: LONG_NAME,
      start_date: '2026-07-01',
      end_date: '2026-07-31',
      row1_base_24: 0,
      row2_base_reduced: 0,
      row3_base_zero: 0,
      row4_output_vat: 0,
      row5_input_vat: 0,
      row6_intra_eu_acquisition: 0,
      row7_other_acquisition: 0,
      net_vat_due: 62407,
      vd_intra_eu_services: 0,
      review_flags: [],
    } as never);
    wrap(reportsRoute, '/reports', client);
    expect(await screen.findByText(/VAT to pay so far/)).toBeInTheDocument();

    // Same client, failing refetch: the cached figure stays but is not live.
    cleanup();
    vi.mocked(getKmd).mockRejectedValue(new Error('503 offline'));
    wrap(reportsRoute, '/reports', client);
    expect(
      await screen.findByText(/last loaded — not refreshed/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/so far/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('renders the period title as the page h1 and focuses it on entry', async () => {
    vi.mocked(getKmd).mockResolvedValue({
      reporting_period_id: 7,
      period_name: LONG_NAME,
      start_date: '2026-07-01',
      end_date: '2026-07-31',
      row1_base_24: 0,
      row2_base_reduced: 0,
      row3_base_zero: 0,
      row4_output_vat: 0,
      row5_input_vat: 0,
      row6_intra_eu_acquisition: 0,
      row7_other_acquisition: 0,
      net_vat_due: 0,
      vd_intra_eu_services: 0,
      review_flags: [],
    } as never);

    // A real history so screen-entry's own entry check holds.
    window.history.replaceState(null, '', '/reports');
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createBrowserRouter([
      {
        path: '/reports',
        element: <Link to="/reports/periods/7">open period</Link>,
      },
      { path: '/reports/periods/:id', element: <PeriodScreen /> },
    ]);
    render(
      <QueryClientProvider client={qc}>
        <UnsavedChangesProvider onUnauthorized={() => undefined}>
          <RouterProvider router={router} />
        </UnsavedChangesProvider>
      </QueryClientProvider>,
    );
    await userEvent.click(
      await screen.findByRole('link', { name: 'open period' }),
    );

    const h1 = await screen.findByRole('heading', {
      level: 1,
      name: new RegExp(LONG_NAME),
    });
    // The whole long title is in the DOM and may wrap at 320px.
    expect(h1).toHaveTextContent(LONG_NAME);
    expect(h1).toHaveClass('[overflow-wrap:anywhere]');
    await waitFor(() => expect(h1).toHaveFocus());
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});

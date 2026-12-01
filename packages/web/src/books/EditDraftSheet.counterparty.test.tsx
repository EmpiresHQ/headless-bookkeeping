import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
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
  onboardEntity: vi.fn(),
  postExpense: vi.fn(),
  updateExpenseDraft: vi.fn(),
  updateInvoiceDraft: vi.fn(),
}));
import {
  getCategories,
  getDocuments,
  getEntities,
  getExpense,
  getExpenses,
  getInvoices,
  listApprovals,
  onboardEntity,
  updateExpenseDraft,
  updateInvoiceDraft,
  type Entity,
  type SalesInvoice,
} from '../api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { AppToaster } from '../ui/toast';
import { counterpartyAddedOutcome } from './CounterpartyField';
import { ExpenseScreen } from './ExpenseScreen';
import { InvoiceScreen } from './InvoiceScreen';

const EXPENSE = {
  id: 12,
  document_id: null,
  supplier_id: 3,
  category: 'rent',
  gross_amount: 12345,
  vat_amount: 2227,
  currency: 'EUR',
  tax_point_date: '2026-06-25',
  status: 'draft',
  supplier_invoice_number: 'A-183',
  ai_confidence: null,
  claimant_id: null,
  company_addressed_receipt: null,
  created_at: 1750830000,
};

const ENTITIES = [
  {
    id: 3,
    role: 'supplier',
    country: 'EE',
    name: 'AS Merko Ehitus',
    goods_vs_services: null,
    tax_status: null,
  },
  {
    id: 7,
    role: 'customer',
    country: 'EE',
    name: 'Nordic Consulting OÜ',
    goods_vs_services: null,
    tax_status: null,
  },
] as Entity[];

const NEW_SUPPLIER = {
  id: 41,
  role: 'supplier',
  country: 'EE',
  name: 'Uus Tarnija OÜ',
  goods_vs_services: 'goods',
  tax_status: 'unknown',
} as Entity;

const NEW_CUSTOMER = {
  id: 42,
  role: 'customer',
  country: 'FI',
  name: 'Uusi Asiakas Oy',
  goods_vs_services: 'services',
  tax_status: 'unknown',
} as Entity;

const CATEGORIES = [
  { key: 'rent', label: 'Rent', accountCode: '5100' },
  { key: 'software', label: 'Software', accountCode: '5200' },
];

const INVOICE: SalesInvoice = {
  supply_type: null,
  service_place_rule: 'general',
  id: 3,
  customer_id: 7,
  invoice_number: '2026-018',
  gross_amount: 120001,
  vat_amount: 21639,
  currency: 'EUR',
  tax_point_date: '2026-07-04',
  due_date: null,
  document_id: null,
  status: 'draft',
  sent_at: null,
  reconciled: false,
};

/** The entity list gains a row the moment the creation succeeds, so the
 *  post-create invalidation sees it (as a real backend would). */
let extra: Entity[] = [];

function providers(node: React.ReactNode, entry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <MemoryRouter initialEntries={[entry]}>{node}</MemoryRouter>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
}

function mountExpense() {
  vi.mocked(getExpense).mockResolvedValue({ ...EXPENSE } as never);
  vi.mocked(getExpenses).mockResolvedValue([] as never);
  vi.mocked(getDocuments).mockResolvedValue([] as never);
  vi.mocked(listApprovals).mockResolvedValue([] as never);
  providers(
    <>
      <AppToaster />
      <Routes>
        <Route path="/books/expenses/:id" element={<ExpenseScreen />} />
      </Routes>
    </>,
    '/books/expenses/12',
  );
}

function mountInvoice() {
  vi.mocked(getInvoices).mockResolvedValue([INVOICE] as never);
  vi.mocked(listApprovals).mockResolvedValue([] as never);
  providers(
    <>
      <AppToaster />
      <Routes>
        <Route path="/books/invoices/:id" element={<InvoiceScreen />} />
      </Routes>
    </>,
    '/books/invoices/3',
  );
}

async function openEditor() {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit draft…' }));
  return screen.findByRole('dialog');
}

async function startNew(sheet: HTMLElement, who: 'supplier' | 'customer') {
  fireEvent.click(within(sheet).getByRole('button', { name: 'Change' }));
  fireEvent.click(
    await within(sheet).findByRole('button', {
      name: new RegExp(`New ${who}…`),
    }),
  );
  return within(sheet).findByRole('group', { name: `New ${who}` });
}

function fillNew(
  group: HTMLElement,
  who: 'supplier' | 'customer',
  values: { name: string; country: string; regKey: string },
) {
  fireEvent.change(within(group).getByLabelText('Name'), {
    target: { value: values.name },
  });
  fireEvent.change(within(group).getByLabelText('Country'), {
    target: { value: values.country },
  });
  fireEvent.change(within(group).getByLabelText('Registration key'), {
    target: { value: values.regKey },
  });
  fireEvent.click(within(group).getByRole('button', { name: `Add ${who}` }));
}

beforeEach(() => {
  vi.resetAllMocks();
  extra = [];
  vi.mocked(getEntities).mockImplementation(
    async () => [...ENTITIES, ...extra] as never,
  );
  vi.mocked(getCategories).mockResolvedValue(CATEGORIES as never);
});

describe('Edit draft — counterparty picker with inline add', () => {
  it.each(['expense', 'invoice'] as const)(
    'preserves a recorded counterparty of another role while editing %s amounts',
    async (kind) => {
      vi.mocked(getEntities).mockResolvedValue(
        ENTITIES.map((entity) => ({
          ...entity,
          role: entity.role === 'supplier' ? 'customer' : 'supplier',
        })),
      );
      vi.mocked(updateExpenseDraft).mockResolvedValue(EXPENSE as never);
      vi.mocked(updateInvoiceDraft).mockResolvedValue(INVOICE);
      if (kind === 'expense') mountExpense();
      else mountInvoice();
      const sheet = await openEditor();
      expect(
        await within(sheet).findByText(
          kind === 'expense' ? 'AS Merko Ehitus' : 'Nordic Consulting OÜ',
        ),
      ).toBeVisible();
      fireEvent.change(within(sheet).getByLabelText(/^Gross/), {
        target: { value: '777.00' },
      });
      fireEvent.click(
        within(sheet).getByRole('button', { name: 'Save draft' }),
      );
      await waitFor(() => {
        if (kind === 'expense')
          expect(updateExpenseDraft).toHaveBeenCalledWith(
            12,
            expect.objectContaining({ supplier_id: 3, gross_amount: 77700 }),
          );
        else
          expect(updateInvoiceDraft).toHaveBeenCalledWith(
            3,
            expect.objectContaining({ customer_id: 7, gross_amount: 77700 }),
          );
      });
    },
  );

  it('adds a NEW supplier without losing the typed amount and date, then saves it', async () => {
    vi.mocked(onboardEntity).mockImplementationOnce(async () => {
      extra = [NEW_SUPPLIER];
      return NEW_SUPPLIER as never;
    });
    vi.mocked(updateExpenseDraft).mockResolvedValue(EXPENSE as never);
    mountExpense();
    const sheet = await openEditor();

    // The recorded supplier arrives as the picker's initial identity.
    expect(await within(sheet).findByText('AS Merko Ehitus')).toBeVisible();

    const gross = within(sheet).getByLabelText(/^Gross/);
    fireEvent.change(gross, { target: { value: '77.00' } });
    const date = within(sheet).getByLabelText('Tax point date');
    fireEvent.change(date, { target: { value: '2026-07-01' } });

    const group = await startNew(sheet, 'supplier');
    fillNew(group, 'supplier', {
      name: 'Uus Tarnija OÜ',
      country: 'EE',
      regKey: 'EE123456789',
    });

    // Added: picked, and the document's own values are untouched.
    expect(await within(sheet).findByText('Uus Tarnija OÜ')).toBeVisible();
    expect(within(sheet).getByLabelText(/^Gross/)).toHaveValue('77.00');
    expect(within(sheet).getByLabelText('Tax point date')).toHaveValue(
      '2026-07-01',
    );

    fireEvent.click(within(sheet).getByRole('button', { name: 'Save draft' }));
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(
        12,
        expect.objectContaining({
          supplier_id: 41,
          gross_amount: 7700,
          tax_point_date: '2026-07-01',
        }),
      ),
    );
    expect(onboardEntity).toHaveBeenCalledWith({
      role: 'supplier',
      name: 'Uus Tarnija OÜ',
      country: 'EE',
      registrationKey: 'EE123456789',
      goodsVsServices: 'unknown',
      taxStatus: 'unknown',
    });
  });

  it('adds a NEW customer to a draft invoice and saves it', async () => {
    vi.mocked(onboardEntity).mockImplementationOnce(async () => {
      extra = [NEW_CUSTOMER];
      return NEW_CUSTOMER as never;
    });
    vi.mocked(updateInvoiceDraft).mockResolvedValue(INVOICE as never);
    mountInvoice();
    const sheet = await openEditor();

    expect(
      await within(sheet).findByText('Nordic Consulting OÜ'),
    ).toBeVisible();
    const group = await startNew(sheet, 'customer');
    fillNew(group, 'customer', {
      name: 'Uusi Asiakas Oy',
      country: 'FI',
      regKey: 'FI12345678',
    });
    expect(await within(sheet).findByText('Uusi Asiakas Oy')).toBeVisible();

    fireEvent.click(within(sheet).getByRole('button', { name: 'Save draft' }));
    await waitFor(() =>
      expect(updateInvoiceDraft).toHaveBeenCalledWith(
        3,
        expect.objectContaining({ customer_id: 42 }),
      ),
    );
  });

  it('a failed add keeps the document values and blocks the save until it is discarded', async () => {
    vi.mocked(onboardEntity).mockRejectedValue(
      new Error('400 registration key already exists'),
    );
    vi.mocked(updateExpenseDraft).mockResolvedValue(EXPENSE as never);
    mountExpense();
    const sheet = await openEditor();

    const gross = within(sheet).getByLabelText(/^Gross/);
    fireEvent.change(gross, { target: { value: '88.00' } });
    const date = within(sheet).getByLabelText('Tax point date');
    fireEvent.change(date, { target: { value: '2026-07-02' } });

    const group = await startNew(sheet, 'supplier');
    fillNew(group, 'supplier', {
      name: 'Dup Tarnija OÜ',
      country: 'EE',
      regKey: 'EE999999999',
    });

    // Refused, stated, and every typed document value survives.
    expect(
      await within(sheet).findByText(/Adding the supplier was not confirmed/),
    ).toBeVisible();
    expect(within(sheet).getByLabelText(/^Gross/)).toHaveValue('88.00');
    expect(within(sheet).getByLabelText('Tax point date')).toHaveValue(
      '2026-07-02',
    );
    // A half-finished add blocks the save (the sheet would drop the intent).
    expect(
      within(sheet).getByRole('button', { name: 'Save draft' }),
    ).toBeDisabled();
    expect(
      within(sheet).getByText(/Finish adding the new supplier/),
    ).toBeVisible();

    // Discarding the add makes the draft saveable again — with no supplier.
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Discard new supplier' }),
    );
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save draft' }));
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(
        12,
        expect.objectContaining({
          supplier_id: null,
          gross_amount: 8800,
          tax_point_date: '2026-07-02',
        }),
      ),
    );
  });

  it('keeps the recorded id through a late lookup and closes untouched without a prompt', async () => {
    let resolveEntities!: (rows: Entity[]) => void;
    vi.mocked(getEntities).mockReturnValue(
      new Promise<Entity[]>((resolve) => {
        resolveEntities = resolve;
      }) as never,
    );
    mountExpense();
    const sheet = await openEditor();

    // Loading: the recorded id is the fact; no name is invented.
    expect(await within(sheet).findByText('Supplier #3')).toBeVisible();
    expect(within(sheet).getByText(/name not loaded yet/)).toBeVisible();

    // The lookup arrives with the row: still the same selection.
    resolveEntities(ENTITIES);
    expect(await within(sheet).findByText('AS Merko Ehitus')).toBeVisible();

    // Untouched: closing must not ask to discard (the arriving lookup is
    // not an edit).
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(updateExpenseDraft).not.toHaveBeenCalled();
  });
});

describe('counterpartyAddedOutcome', () => {
  it('says a new record is not linked yet', () => {
    expect(
      counterpartyAddedOutcome({
        context: 'new',
        label: 'Supplier',
        id: 41,
        role: 'supplier',
      }),
    ).toBe(
      'Supplier added (#41) — it is linked to nothing until the expense is created.',
    );
    expect(
      counterpartyAddedOutcome({
        context: 'new',
        label: 'Customer',
        id: 42,
        role: 'customer',
      }),
    ).toBe(
      'Customer added (#42) — it is linked to nothing until the invoice is created.',
    );
  });

  it('says an edited draft links it on save', () => {
    expect(
      counterpartyAddedOutcome({
        context: 'edit',
        label: 'Supplier',
        id: 41,
        role: 'supplier',
      }),
    ).toBe('Supplier added (#41) — save the draft to link it.');
  });
});

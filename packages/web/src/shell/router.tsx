import {
  Navigate,
  createBrowserRouter,
  useLocation,
  type RouteObject,
} from 'react-router-dom';
import { NotFoundScreen } from './NotFoundScreen';
import { Root } from './Root';
import { lazyScreen } from './ScreenFailure';

/* Route-level code-split (Plan 07 Task 8): every screen is its own chunk;
 * the shell (Root/TokenGate/AppLayout) stays eager so first paint and the
 * sign-in surface never wait on a screen chunk. The Suspense boundary
 * lives in AppLayout around the Outlet, inside the ScreenBoundary that
 * turns a chunk that fails to load into a failed screen (issue #292). The
 * explicit `.then((m) => ({ default: m.X }))` shape is deliberate — named
 * exports stay named, and tsc verifies each screen still exports its name. */
const InboxScreen = lazyScreen(() =>
  import('../inbox/InboxScreen').then((m) => ({ default: m.InboxScreen })),
);
const OverviewScreen = lazyScreen(() =>
  import('../overview/OverviewScreen').then((m) => ({
    default: m.OverviewScreen,
  })),
);
const DocumentsScreen = lazyScreen(() =>
  import('../documents/DocumentsScreen').then((m) => ({
    default: m.DocumentsScreen,
  })),
);
const TriageDocScreen = lazyScreen(() =>
  import('../inbox/TriageDocScreen').then((m) => ({
    default: m.TriageDocScreen,
  })),
);
const ApprovalScreen = lazyScreen(() =>
  import('../inbox/ApprovalScreen').then((m) => ({
    default: m.ApprovalScreen,
  })),
);
const BooksScreen = lazyScreen(() =>
  import('../books/BooksScreen').then((m) => ({ default: m.BooksScreen })),
);
const ExpenseScreen = lazyScreen(() =>
  import('../books/ExpenseScreen').then((m) => ({ default: m.ExpenseScreen })),
);
const InvoiceScreen = lazyScreen(() =>
  import('../books/InvoiceScreen').then((m) => ({ default: m.InvoiceScreen })),
);
const DocumentScreen = lazyScreen(() =>
  import('../books/DocumentScreen').then((m) => ({
    default: m.DocumentScreen,
  })),
);
const CreditNoteCreateScreen = lazyScreen(() =>
  import('../books/CreditNoteCreateScreen').then((m) => ({
    default: m.CreditNoteCreateScreen,
  })),
);
const CreditNoteScreen = lazyScreen(() =>
  import('../books/CreditNoteScreen').then((m) => ({
    default: m.CreditNoteScreen,
  })),
);
const StatementsScreen = lazyScreen(() =>
  import('../bank/StatementsScreen').then((m) => ({
    default: m.StatementsScreen,
  })),
);
const ImportScreen = lazyScreen(() =>
  import('../bank/ImportScreen').then((m) => ({ default: m.ImportScreen })),
);
const StatementScreen = lazyScreen(() =>
  import('../bank/StatementScreen').then((m) => ({
    default: m.StatementScreen,
  })),
);
const TxScreen = lazyScreen(() =>
  import('../bank/TxScreen').then((m) => ({ default: m.TxScreen })),
);
const ReportsScreen = lazyScreen(() =>
  import('../reports/ReportsScreen').then((m) => ({
    default: m.ReportsScreen,
  })),
);
const PeriodScreen = lazyScreen(() =>
  import('../reports/PeriodScreen').then((m) => ({ default: m.PeriodScreen })),
);
const PeriodItemsScreen = lazyScreen(() =>
  import('../reports/PeriodItemsScreen').then((m) => ({
    default: m.PeriodItemsScreen,
  })),
);
const SubmissionsScreen = lazyScreen(() =>
  import('../reports/SubmissionsScreen').then((m) => ({
    default: m.SubmissionsScreen,
  })),
);
const SettingsScreen = lazyScreen(() =>
  import('../settings/SettingsScreen').then((m) => ({
    default: m.SettingsScreen,
  })),
);
const AccountsScreen = lazyScreen(() =>
  import('../settings/AccountsScreen').then((m) => ({
    default: m.AccountsScreen,
  })),
);
const AccountScreen = lazyScreen(() =>
  import('../settings/AccountScreen').then((m) => ({
    default: m.AccountScreen,
  })),
);
const VatCodesScreen = lazyScreen(() =>
  import('../settings/VatCodesScreen').then((m) => ({
    default: m.VatCodesScreen,
  })),
);
const OrganizationScreen = lazyScreen(() =>
  import('../settings/OrganizationScreen').then((m) => ({
    default: m.OrganizationScreen,
  })),
);
const EntitiesScreen = lazyScreen(() =>
  import('../settings/EntitiesScreen').then((m) => ({
    default: m.EntitiesScreen,
  })),
);
const EntityScreen = lazyScreen(() =>
  import('../settings/EntityScreen').then((m) => ({ default: m.EntityScreen })),
);
const CategoriesScreen = lazyScreen(() =>
  import('../settings/CategoriesScreen').then((m) => ({
    default: m.CategoriesScreen,
  })),
);
const EnrollScreen = lazyScreen(() =>
  import('../settings/EnrollScreen').then((m) => ({ default: m.EnrollScreen })),
);
const MailboxScreen = lazyScreen(() =>
  import('../settings/MailboxScreen').then((m) => ({
    default: m.MailboxScreen,
  })),
);
const TelegramScreen = lazyScreen(() =>
  import('../settings/TelegramScreen').then((m) => ({
    default: m.TelegramScreen,
  })),
);
const LlmScreen = lazyScreen(() =>
  import('../settings/LlmScreen').then((m) => ({ default: m.LlmScreen })),
);
const PolicyScreen = lazyScreen(() =>
  import('../settings/PolicyScreen').then((m) => ({ default: m.PolicyScreen })),
);

/** Old flat-tab URL → new section URL (?seg= preselects the tab where the
 *  target screen has one). */
const LEGACY_REDIRECTS: Record<string, string> = {
  '/org': '/settings/organization',
  '/entities': '/settings/entities',
  '/categories': '/settings/categories',
  '/enroll': '/settings/enroll',
  '/expenses': '/books?seg=expenses',
  '/invoices': '/books?seg=invoices',
  '/credit-notes': '/books?seg=credit-notes',
  '/intake': '/inbox?seg=triage',
  '/approvals': '/inbox?seg=approvals',
  '/kmd': '/reports',
  '/periods': '/reports',
};

/** Navigate that merges the target's ?tab with the incoming search params
 *  (keeps deep links like /intake?expand=5 working after redirect). */
function RedirectMergingSearch({ to }: { to: string }) {
  const location = useLocation();
  const [pathname, targetSearch] = to.split('?');
  const merged = new URLSearchParams(location.search);
  new URLSearchParams(targetSearch).forEach((v, k) => merged.set(k, v));
  const search = merged.toString();
  return <Navigate to={search ? `${pathname}?${search}` : pathname} replace />;
}

/** The mailbox OAuth callback bounces the browser to `/?mailbox=connected`
 *  or `/?mailbox_error=…` (mailbox.controller.ts:119-164). Route the result
 *  to the Mailbox screen instead of dropping it at the Inbox redirect. */
function RootRedirect() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const to =
    params.has('mailbox') || params.has('mailbox_error')
      ? `/settings/mailbox${location.search}`
      : '/overview';
  return <Navigate to={to} replace />;
}

export function buildRoutes(): RouteObject[] {
  return [
    {
      element: <Root />,
      children: [
        { path: '/', element: <RootRedirect /> },
        { path: '/inbox', element: <InboxScreen /> },
        { path: '/overview', element: <OverviewScreen /> },
        // The unified register replaces the old /documents redirect; the
        // source archive stays at /books?seg=documents.
        { path: '/documents', element: <DocumentsScreen /> },
        { path: '/inbox/doc/:id', element: <TriageDocScreen /> },
        { path: '/inbox/approval/:id', element: <ApprovalScreen /> },
        { path: '/books', element: <BooksScreen /> },
        { path: '/books/expenses/:id', element: <ExpenseScreen /> },
        { path: '/books/invoices/:id', element: <InvoiceScreen /> },
        { path: '/books/documents/:id', element: <DocumentScreen /> },
        // Static 'new' outranks ':id' in v7 route ranking — order is not load-bearing.
        {
          path: '/books/credit-notes/new',
          element: <CreditNoteCreateScreen />,
        },
        { path: '/books/credit-notes/:id', element: <CreditNoteScreen /> },
        { path: '/bank', element: <StatementsScreen /> },
        { path: '/bank/import', element: <ImportScreen /> },
        { path: '/bank/statements/:id', element: <StatementScreen /> },
        { path: '/bank/statements/:id/tx/:txId', element: <TxScreen /> },
        { path: '/reports', element: <ReportsScreen /> },
        { path: '/reports/periods/:id', element: <PeriodScreen /> },
        {
          path: '/reports/periods/:id/undecided/:bucket',
          element: <PeriodItemsScreen />,
        },
        {
          path: '/reports/periods/:id/submissions',
          element: <SubmissionsScreen />,
        },
        { path: '/settings', element: <SettingsScreen /> },
        { path: '/settings/organization', element: <OrganizationScreen /> },
        { path: '/settings/entities', element: <EntitiesScreen /> },
        { path: '/settings/entities/:id', element: <EntityScreen /> },
        // Read-only reference directories (packet 07). Static ':code' after
        // the exact route is route-ranking, not order-dependent.
        { path: '/settings/accounts', element: <AccountsScreen /> },
        { path: '/settings/accounts/:code', element: <AccountScreen /> },
        { path: '/settings/vat-codes', element: <VatCodesScreen /> },
        { path: '/settings/categories', element: <CategoriesScreen /> },
        { path: '/settings/enroll', element: <EnrollScreen /> },
        { path: '/settings/mailbox', element: <MailboxScreen /> },
        { path: '/settings/telegram', element: <TelegramScreen /> },
        { path: '/settings/llm', element: <LlmScreen /> },
        { path: '/settings/policy', element: <PolicyScreen /> },
        ...Object.entries(LEGACY_REDIRECTS).map(([from, to]) => ({
          path: from,
          element: <RedirectMergingSearch to={to} />,
        })),
        // Issue #291: an unknown address is said, not silently redirected.
        { path: '*', element: <NotFoundScreen /> },
      ],
    },
  ];
}

export function buildRouter() {
  return createBrowserRouter(buildRoutes());
}

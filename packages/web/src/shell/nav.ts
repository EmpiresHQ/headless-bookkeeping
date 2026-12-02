import {
  BarChart3,
  BookMarked,
  BookOpen,
  Inbox,
  Landmark,
  LayoutDashboard,
  Percent,
  Settings,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  Icon: LucideIcon;
}

export const NAV_ITEMS: NavItem[] = [
  { to: '/overview', label: 'Overview', Icon: LayoutDashboard },
  { to: '/documents', label: 'Documents', Icon: BookOpen },
  { to: '/inbox', label: 'Inbox', Icon: Inbox },
  { to: '/bank', label: 'Bank', Icon: Landmark },
  { to: '/reports', label: 'Reports', Icon: BarChart3 },
  { to: '/settings/entities', label: 'Counterparties', Icon: Users },
  // Read-only reference directories (packet 07). They live under Settings and
  // stay off the five phone tabs (MOBILE_NAV_ITEMS is an explicit allow-list).
  { to: '/settings/accounts', label: 'Accounts', Icon: BookMarked },
  { to: '/settings/vat-codes', label: 'VAT codes', Icon: Percent },
  { to: '/settings', label: 'Settings', Icon: Settings },
];

/** Five primary destinations fit a 320px phone. Directories remain reachable
 * through Settings; the document-review queue stays linked from Overview. */
export const MOBILE_NAV_ITEMS = NAV_ITEMS.filter((item) =>
  ['/overview', '/documents', '/bank', '/reports', '/settings'].includes(
    item.to,
  ),
);

export function navIsActive(to: string, pathname: string): boolean {
  if (to === '/documents')
    return pathname === '/documents' || pathname.startsWith('/books');
  // A settings SUB-page belongs to its own nav entry: the plain Settings row
  // must not light up alongside it (and vice versa).
  if (to === '/settings') {
    return (
      pathname.startsWith('/settings') &&
      !NAV_ITEMS.some(
        (item) =>
          item.to !== '/settings' &&
          (pathname === item.to || pathname.startsWith(`${item.to}/`)),
      )
    );
  }
  return pathname === to || pathname.startsWith(`${to}/`);
}

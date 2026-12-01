import {
  BarChart3,
  BookOpen,
  Inbox,
  Landmark,
  LayoutDashboard,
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
  if (to === '/settings' && pathname.startsWith('/settings/entities'))
    return false;
  return pathname === to || pathname.startsWith(`${to}/`);
}

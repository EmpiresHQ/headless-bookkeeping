import { Link, useLocation } from 'react-router-dom';
import { MOBILE_NAV_ITEMS, navIsActive } from './nav';

export function TabBar({ inboxCount = 0 }: { inboxCount?: number }) {
  const { pathname } = useLocation();
  const active = (to: string) =>
    to === '/settings'
      ? pathname.startsWith('/settings')
      : navIsActive(to, pathname) ||
        (to === '/documents' && pathname.startsWith('/inbox'));
  return (
    <nav
      data-tabbar
      className="fixed inset-x-0 bottom-0 z-30 flex justify-around border-t border-line h-[var(--tabbar-h)] bg-surface/95 pb-[max(var(--safe-bottom),8px)] pt-0.5 backdrop-blur lg:hidden"
    >
      {MOBILE_NAV_ITEMS.map(({ to, label, Icon }) => (
        <Link
          key={to}
          to={to}
          aria-current={active(to) ? 'page' : undefined}
          className={`relative flex min-h-11 min-w-[46px] flex-col items-center justify-center gap-0.5 text-[10px] transition-colors ${
            active(to) ? 'font-semibold text-accent' : 'text-ink-2'
          }`}
        >
          <Icon size={21} strokeWidth={2} />
          {label}
          {to === '/overview' && inboxCount > 0 && (
            <span className="absolute right-0 top-0 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-accent px-1 text-[9px] font-bold text-white">
              {inboxCount}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}

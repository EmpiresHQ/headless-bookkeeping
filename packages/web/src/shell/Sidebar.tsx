import { Link, useLocation } from 'react-router-dom';
import { BrandMark } from './BrandMark';
import { NAV_ITEMS, navIsActive } from './nav';

export function Sidebar({
  onSignOut,
  inboxCount = 0,
}: {
  onSignOut: () => void;
  inboxCount?: number;
}) {
  const { pathname } = useLocation();
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-56 flex-col border-r border-line bg-nav px-3 pb-3 pt-4 lg:flex">
      <div className="flex items-center gap-2 px-2 pb-5 text-[15px] font-semibold">
        <BrandMark className="h-6 w-6" />
        books
      </div>
      {/* The desktop navigation landmark (#378) — the TabBar's <nav> is
          display:none at lg:. */}
      <nav
        aria-label="Primary"
        className="flex min-h-0 flex-col gap-0.5 overflow-y-auto"
      >
        {NAV_ITEMS.map(({ to, label, Icon }) => (
          <Link
            key={to}
            to={to}
            aria-current={navIsActive(to, pathname) ? 'page' : undefined}
            className={`flex min-h-[42px] items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors ${
              navIsActive(to, pathname)
                ? 'bg-tint font-semibold text-accent'
                : 'font-medium text-ink-2 hover:bg-fill hover:text-ink'
            }`}
          >
            <Icon size={17} strokeWidth={2} />
            {label}
            {to === '/inbox' && inboxCount > 0 && (
              <span className="ml-auto rounded-full px-1.5 py-px text-[10px] font-bold text-accent">
                {inboxCount}
              </span>
            )}
          </Link>
        ))}
      </nav>
      <button
        type="button"
        onClick={onSignOut}
        className="mt-auto border-t border-line px-2.5 py-3 text-left text-xs text-ink-2 hover:text-ink"
      >
        Sign out
      </button>
    </aside>
  );
}

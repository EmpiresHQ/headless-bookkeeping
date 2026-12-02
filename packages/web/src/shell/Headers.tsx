import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';

export function LargeTitleHeader({
  title,
  trailing,
}: {
  title: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex items-end justify-between px-5 pb-2.5 pt-6">
      <h1 className="text-[26px] font-semibold leading-tight">{title}</h1>
      {trailing != null && <div className="pb-1">{trailing}</div>}
    </div>
  );
}

/** Stack header with an honest back button: history.back() when we navigated
 *  here in-app; falls back to `backTo` on deep-link entry — by REPLACE
 *  (issue #252): the parent takes the deep-linked entry's place, so its own
 *  Back never bounces into the screen just left. */
export function ScreenHeader({
  title,
  backTo,
  trailing,
  heading,
}: {
  title: string;
  backTo?: string;
  trailing?: ReactNode;
  /** A record's screen (issue #357): the title becomes the page's h1 and
   *  the focus target of a new entry (lib/screenEntry), named by what the
   *  record is — e.g. "Document scan.pdf" around a "1 of 79" title. */
  heading?: string;
}) {
  const navigate = useNavigate();
  const canGoBack = window.history.state?.idx > 0;
  return (
    <div className="flex min-h-[52px] items-center justify-between gap-2 px-4 py-1.5">
      {canGoBack || backTo == null ? (
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="-ml-1 inline-flex min-h-11 items-center rounded-lg px-1 text-[14px] font-semibold text-accent hover:bg-tint"
        >
          ‹ Back
        </button>
      ) : (
        <Link
          to={backTo}
          replace
          className="-ml-1 inline-flex min-h-11 items-center rounded-lg px-1 text-[14px] font-semibold text-accent hover:bg-tint"
        >
          ‹ Back
        </Link>
      )}
      {heading === undefined ? (
        // A long record/period title wraps inside the header row instead of
        // overflowing the 320px layout; the trailing control keeps its box.
        <span className="min-w-0 text-[15px] font-semibold [overflow-wrap:anywhere]">
          {title}
        </span>
      ) : (
        <h1
          data-screen-title=""
          tabIndex={-1}
          aria-label={
            heading.startsWith(title) ? heading : `${heading}, ${title}`
          }
          className="min-w-0 text-[15px] font-semibold outline-none [overflow-wrap:anywhere]"
        >
          {title}
        </h1>
      )}
      <div className="min-w-[44px] flex-none text-right">{trailing}</div>
    </div>
  );
}

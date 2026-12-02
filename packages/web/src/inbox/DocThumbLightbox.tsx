import type { ReactNode } from 'react';
import { useState } from 'react';
import { FileImage } from 'lucide-react';
import {
  DocumentPreviewLightbox,
  usePreviewObjectUrl,
} from './DocumentPreviewLightbox';
import { useOpenOriginal } from './useOpenOriginal';

/**
 * Clickable document thumbnail that opens the full-screen preview lightbox.
 *
 * Drops into a `ListRow`'s `leading` slot the same way {@link DocThumb} does.
 * A navigating `ListRow` keeps `leading` outside its `<Link>` and stretches the
 * link over the row, so when a preview exists the thumb is a `<button>` raised
 * above that overlay (`relative z-10`) and neither it nor the (portaled)
 * lightbox is a descendant of the link: closing the preview can't bubble into a navigation.
 * When there is no preview we render the plain `fallback` glyph with no
 * button, so a tap there lands on the stretched link and navigates with the
 * rest of the row.
 */
export function DocThumbLightbox({
  id,
  className = 'h-12 w-9 rounded-md border border-line',
  fallback,
  label = 'Open document preview',
}: {
  id: number;
  className?: string;
  fallback?: ReactNode;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const thumb = usePreviewObjectUrl(id);
  // The sharp lg variant is only fetched once the lightbox is opened (and
  // released on close); the thumb is the placeholder until it swaps in.
  const lg = usePreviewObjectUrl(id, { size: 'lg', active: open });
  // Open original belongs to this document's open preview (issue #272).
  const original = useOpenOriginal(id, open);

  // Always mounted, driven by `open` (portaled to <body>, so never in the
  // row's link): the close edge returns focus to the thumb (issue #269). It
  // stays mounted even if the thumb gives way to the fallback while open, so
  // the modal still closes through its own lifecycle.
  const lightbox = (
    <DocumentPreviewLightbox
      open={open}
      thumb={thumb}
      lg={lg}
      onClose={() => setOpen(false)}
      original={original}
    />
  );

  // Loading, no preview or a failed read: the row's own glyph, no button
  // (issue #246 — the tap navigates with the row). Only a shown thumbnail
  // opens the preview.
  if (thumb.status !== 'ready') {
    return (
      <>
        {fallback !== undefined ? (
          fallback
        ) : (
          <span
            aria-hidden
            className="flex h-12 w-9 items-center justify-center rounded-md bg-line text-base"
          >
            <FileImage className="h-4 w-4 text-ink-3" aria-hidden />
          </span>
        )}
        {lightbox}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        aria-label={label}
        className="relative z-10 block"
        onClick={() => setOpen(true)}
      >
        <img
          key={thumb.src}
          src={thumb.src}
          alt=""
          onError={() => thumb.reportBroken(thumb.src)}
          className={`${className} object-cover`}
        />
      </button>
      {lightbox}
    </>
  );
}

import { useId } from "react";

// The brand's name and mark (PRD NFR-18). The mark's colours are part of its artwork, as in the
// app icon; the colours of the UI around it are in theme.css.
export const brandName = "Catch";

/** The brand's mark, as large as the rail draws it unless `size` says otherwise. */
export function BrandMark({ size = 22 }: { size?: number }) {
  // An id per instance: two marks on one page must not share a gradient.
  const gradient = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="#67d7c0" />
          <stop offset=".22" stopColor="#57b3ee" />
          <stop offset=".44" stopColor="#8c81f0" />
          <stop offset=".63" stopColor="#cb83db" />
          <stop offset=".82" stopColor="#f4aaac" />
          <stop offset="1" stopColor="#f4d48a" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="62" height="62" rx="20" fill="#fff" />
      <path
        d="M32 8C37 8 37 20 41 23C45 27 56 27 56 32C56 37 45 37 41 41C37 45 37 56 32 56C27 56 27 45 23 41C19 37 8 37 8 32C8 27 20 27 23 23C27 20 27 8 32 8Z"
        fill={`url(#${gradient})`}
      />
      <circle cx="48.5" cy="14.5" r="4.5" fill="#eab3cb" />
    </svg>
  );
}

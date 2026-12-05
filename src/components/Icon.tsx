import type { ReactNode } from "react";
const shapes: Record<string, ReactNode> = {
  question: (
    <>
      <path d="M4 4h16v12H9l-5 4z" />
      <path d="M9 8a3 3 0 0 1 6 0c0 2-3 2-3 4m0 2h.01" />
    </>
  ),
  translate: (
    <>
      <path d="M3 5h11M8 3v2m-3 4c1 4 4 6 8 8M12 5c0 6-3 9-8 12m10 4 4-11 4 11m-7-3h6" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="13" rx="2" />
      <path d="M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4" />
    </>
  ),
  edit: (
    <>
      <path d="m14 5 5 5M4 20l1-5L16 4a2.1 2.1 0 0 1 3 0l1 1a2.1 2.1 0 0 1 0 3L9 19z" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </>
  ),
  sidebar: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </>
  ),
  rotate: (
    <>
      <path d="M4 9a8 8 0 1 1 1 9M4 4v5h5" />
    </>
  ),
  book: (
    <>
      <path d="M4 4h7a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H4z" />
      <path d="M14 7a3 3 0 0 1 3-3h3v15h-3a4 4 0 0 0-3 2" />
    </>
  ),
  library: (
    <>
      <rect x="4" y="4" width="5" height="16" rx="1" />
      <path d="M13 4v16m4-15 4 14M4 8h5" />
    </>
  ),
  recent: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  unread: <circle cx="12" cy="12" r="7" />,
  reading: (
    <>
      <circle cx="12" cy="12" r="7" />
      <path d="M12 5a7 7 0 0 1 0 14Z" fill="currentColor" stroke="none" />
    </>
  ),
  done: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  trash: (
    <>
      <path d="M4 6h16M9 3h6m-9 3 1 14h10l1-14M10 10v6m4-6v6" />
    </>
  ),
  folder: <path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v11H3z" />,
  search: (
    <>
      <circle cx="10" cy="10" r="6" />
      <path d="m15 15 5 5" />
    </>
  ),
  moon: <path d="M19 15A8 8 0 0 1 9 5a8 8 0 1 0 10 10Z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="m9 3-1 3-3 1 1 3-2 2 2 2-1 3 3 1 1 3h6l1-3 3-1-1-3 2-2-2-2 1-3-3-1-1-3z" />
    </>
  ),
  close: <path d="m6 6 12 12M18 6 6 18" />,
  notes: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 8h8m-8 4h8m-8 4h5" />
    </>
  ),
};
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shapes[name] ?? shapes.book}
    </svg>
  );
}

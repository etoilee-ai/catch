import type { ReactNode } from "react";

/**
 * A line icon drawn as the design draws them: shapes on a 24-unit grid, stroked in the text colour.
 * The design draws rail and page icons at 16 and the ones inside rows and fields smaller.
 */
export function Icon({
  children,
  size = 16,
  stroke = 1.7,
}: {
  children: ReactNode;
  size?: number;
  stroke?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** Folder action in file rows and beside a saved location. */
export function FolderIcon({ small = false }: { small?: boolean }) {
  return (
    <Icon size={small ? 13 : 14} stroke={1.8}>
      <path d="M3 7h7l2 2h9v10H3z" />
    </Icon>
  );
}

/** Opens a document reader, distinct from the system's folder action. */
export function BookOpenTextIcon() {
  return (
    <Icon>
      <path d="M12 7v14m0-14C9 5 5 5 2 6v14c3-1 7-1 10 1 3-2 7-2 10-1V6c-3-1-7-1-10 1Z" />
      <path d="M5 9h4m-4 4h4m6-4h4m-4 4h4" />
    </Icon>
  );
}

export function ListIcon({ size = 16 }: { size?: number }) {
  return (
    <Icon size={size}>
      <path d="M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1" />
    </Icon>
  );
}

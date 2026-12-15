import type { ReactNode } from "react";

import "./RowButton.css";

/**
 * A row of a list people choose from, such as the pages in the rail or the projects: rows are
 * tinted on hover and when current, with no dividers between them, as in the design.
 */
export function RowButton({
  current,
  onClick,
  title,
  disabled,
  children,
}: {
  current: boolean;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  title?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="row"
      disabled={disabled}
      aria-current={current ? "true" : undefined}
      onClick={onClick}
      title={title}
    >
      {children}
    </button>
  );
}

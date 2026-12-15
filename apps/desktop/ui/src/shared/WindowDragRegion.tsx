import { isMac } from "../lib/platform";
import "./WindowDragRegion.css";

/** Occupies existing top padding inside a page's scroller, so it cannot cover scrolled content. */
export function WindowDragRegion({ size = "page" }: { size?: "page" | "toolbar" | "compact" }) {
  return isMac ? (
    <div className="window-drag-region" data-size={size} data-tauri-drag-region aria-hidden="true" />
  ) : null;
}

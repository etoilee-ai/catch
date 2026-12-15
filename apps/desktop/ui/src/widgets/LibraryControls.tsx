import { useEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { defineMessages, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { Tooltip } from "../shared/Tooltip";

const messages = defineMessages(
  { filter: "筛选标题或文件名", clear: "清除筛选", files: "切换文件列表" },
  { filter: "Filter titles or filenames", clear: "Clear filter", files: "Toggle file list" },
);

export function LibrarySidebarToggle({ onClick, expanded }: { onClick: () => void; expanded: boolean }) {
  const t = useMessages(messages);
  return (
    <Tooltip hint content={t.files}>
      {(describedBy) => (
        <Button
          small
          variant="ghost"
          data-icon-only=""
          aria-label={t.files}
          aria-expanded={expanded}
          aria-describedby={describedBy}
          onClick={onClick}
          icon={
            <Icon size={14}>
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </Icon>
          }
        />
      )}
    </Tooltip>
  );
}

export function LibraryFilter({
  filter,
  onChange,
  input,
  onClear,
}: {
  filter: string;
  onChange: (value: string) => void;
  input: RefObject<HTMLInputElement | null>;
  onClear: () => void;
}) {
  const t = useMessages(messages);
  return (
    <div className="library-filter">
      <div className="library-filter-field">
        <input
          ref={input}
          aria-label={t.filter}
          placeholder={t.filter}
          value={filter}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && filter) {
              event.stopPropagation();
              onClear();
            }
          }}
        />
        {filter && (
          <Button
            small
            variant="ghost"
            data-icon-only=""
            aria-label={t.clear}
            onClick={onClear}
            icon={
              <Icon size={12}>
                <path d="m6 6 12 12 M6 18 18 6" />
              </Icon>
            }
          />
        )}
      </div>
    </div>
  );
}

function layoutQuery(query: string) {
  function subscribe(changed: () => void) {
    const media = window.matchMedia(query);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }
  return { subscribe, snapshot: () => window.matchMedia(query).matches };
}

const narrowLayout = layoutQuery("(max-width: 650px)");
const fitsSelect = layoutQuery("(min-width: 390px)");

export function useNarrowLibrary() {
  return useSyncExternalStore(narrowLayout.subscribe, narrowLayout.snapshot);
}

export function useLibraryModePicker() {
  const compact = useNarrowLibrary();
  const canSelect = useSyncExternalStore(fitsSelect.subscribe, fitsSelect.snapshot);
  if (!compact) return "segments";
  return canSelect ? "select" : "menu";
}

export function useLibraryFocus(narrow: boolean, filesHidden: boolean) {
  const reader = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!narrow && !filesHidden) return;
    const target = filesHidden ? ".library-filebar button" : ".library-filter input";
    reader.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
  }, [narrow, filesHidden]);
  useEffect(() => {
    back.current?.focus();
  }, []);
  return { reader, back };
}

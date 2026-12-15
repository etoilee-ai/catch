import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useApi } from "../api";
import { defineMessages, useMessages } from "../lib/i18n";
import { libraryBodyQuery } from "../queries/library";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { SkeletonRows } from "../shared/states";
import { MarkdownCodeFrame } from "../shared/MarkdownCode";
import { renderLibraryCode, renderCompactCode } from "./LibraryCode";
import { LibraryDocument, messageGroups, type ReadingOptions } from "./LibraryDocument";
import { LibraryFind, useLibraryFind } from "./LibraryFind";
import { FocusTrigger, LibraryFocusBar, useReadingFocus } from "./LibraryFocus";
import type { MoreItem } from "../shared/MoreMenu";
import { useAgent } from "./agents";
import { LibraryFileActions } from "./LibraryFileActions";
import { readLibraryDocument } from "./library-document";
import { useLibraryResume } from "./library-resume";
import { LibraryResume } from "./LibraryResume";
import { useLibraryOutline } from "./LibraryOutline";
import { useReadView } from "./ReadView";
import { LibraryUpdateFailure } from "./LibraryStates";

const messages = defineMessages(
  {
    body: "会话正文",
    reading: "正在读取…",
    failed: "无法读取会话文件，请检查文件是否存在及读取权限。",
    newContent: "查看新增内容",
  },
  {
    body: "Conversation document",
    reading: "Reading…",
    failed: "Could not read the conversation file. Check that it exists and is readable.",
    newContent: "Show new content",
  },
);

type Location = {
  header: HTMLDivElement | null;
  shareMenu: ((items: MoreItem[]) => void) | undefined;
  rail: HTMLDivElement | null;
  title: string;
  root: string;
  path: string;
  identity: string;
};

export function LibraryReading({
  navigation,
  update,
  options,
  ...props
}: Location & {
  navigation: ReactNode;
  options: ReadingOptions;
  update: (options: ReadingOptions) => void;
}) {
  const api = useApi(),
    t = useMessages(messages);
  const query = useQuery(libraryBodyQuery(api, props.root, props.path, props.identity));
  const view = useReadView(query, {
    title: t.failed,
    reading: <SkeletonRows count={6} label={t.reading} delayed />,
  });
  const scroll = useRef<HTMLDivElement>(null);
  const find = useLibraryFind(scroll);
  const focus = useReadingFocus(scroll, props.header, find.open);
  const { toggle, outline, turns } = useLibraryOutline(scroll, view.ready);
  const { followRef, resumed, toTop } = useLibraryResume(scroll, props.identity, view.ready, find.origin);
  const previous = useRef<string | undefined>(undefined);
  const [more, setMore] = useState(false);
  const text = view.ready ? view.data : undefined;
  const parsed = useMemo(() => (text ? readLibraryDocument(text) : null), [text]);
  const agentName = useAgent(parsed?.agentId ?? "")?.name;
  const search = find.open && (
    <LibraryFind scroll={scroll} find={find} rail={focus.active ? null : props.rail} agentName={agentName} />
  );
  const groups = useMemo(
    () => (parsed ? messageGroups(parsed.messages, options.mode) : null),
    [parsed, options.mode],
  );
  const logs = useCallback((expand: boolean) => {
    scroll.current?.querySelectorAll<HTMLDetailsElement>("details.library-work").forEach((log) => {
      log.open = expand;
    });
  }, []);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (
      element &&
      previous.current !== undefined &&
      text?.startsWith(previous.current) &&
      text !== previous.current
    ) {
      if (followRef.current) element.scrollTop = element.scrollHeight;
      else setMore(true);
    }
    previous.current = text;
  }, [text, followRef]);
  return (
    <>
      {props.header &&
        createPortal(
          focus.active ? (
            <LibraryFocusBar
              title={props.title}
              exit={focus.toggle}
              turns={turns}
              search={search}
              find={find.show}
            />
          ) : (
            <div className="library-filebar" data-tauri-drag-region="">
              {navigation}
              <LibraryFileActions
                title={props.title}
                shareMenu={props.shareMenu}
                toggle={toggle}
                path={props.path}
                find={find.show}
                search={search}
                focus={view.ready && <FocusTrigger toggle={focus.toggle} />}
                options={parsed ? options : null}
                update={update}
                logs={groups?.some((group) => group.logs.size) ? logs : null}
              />
            </div>
          ),
          props.header,
        )}
      {view.ready && query.isError && <LibraryUpdateFailure error={query.error} retry={query.refetch} />}
      {!focus.active && resumed !== null && <LibraryResume first={resumed} groups={groups} toTop={toTop} />}
      <div className="library-reading" role="region" aria-label={t.body}>
        <div className="library-document-pane">
          <div
            className="library-prose"
            ref={scroll}
            onScroll={(event) => {
              const element = event.currentTarget;
              followRef.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 2;
              if (followRef.current) setMore(false);
            }}
          >
            {view.ready ? (
              <MarkdownCodeFrame value={options.mode === "compact" ? renderCompactCode : renderLibraryCode}>
                <LibraryDocument
                  title={props.title}
                  text={view.data}
                  agentName={agentName}
                  parsed={parsed}
                  groups={groups}
                  options={options}
                />
              </MarkdownCodeFrame>
            ) : (
              view.shown
            )}
          </div>
          {more && (
            <div className="library-new-content">
              <Button
                small
                icon={
                  <Icon size={12}>
                    <path d="M12 4v16 M6 14l6 6 6-6" />
                  </Icon>
                }
                onClick={() => {
                  if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
                  setMore(false);
                }}
              >
                {t.newContent}
              </Button>
            </div>
          )}
        </div>
        {!focus.active && outline}
      </div>
    </>
  );
}

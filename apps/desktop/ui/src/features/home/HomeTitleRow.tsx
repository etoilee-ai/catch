import { useId, useState, type ReactNode } from "react";

import type { SyncState } from "../../api";
import { useMessages } from "../../lib/i18n";
import { Icon } from "../../shared/Icon";
import { Tooltip } from "../../shared/Tooltip";
import { SyncFailure } from "../../widgets/SyncFailure";
import { messages } from "./messages";

type FailedSync = Extract<SyncState, { state: "failed" }>;

/**
 * Today's headline (`title`) and, after a sync that failed, an icon beside it: what that sync did
 * not read may hold today's conversations, whether the headline says none or counts some. The icon stands in for 「详情」: it
 * opens, under what stands below the headline (`children`) so the headline keeps its subline, one
 * sentence with its retry and the failing system's words. It starts closed, since what was read
 * still shows.
 */
export function HomeTitleRow({
  failed,
  title,
  actions,
  children,
}: {
  failed: FailedSync | null;
  title: ReactNode;
  actions: ReactNode;
  children: ReactNode;
}) {
  const t = useMessages(messages);
  const [open, setOpen] = useState(false);
  const panel = useId();
  // A later failure starts closed again, as the first one did.
  if (failed === null && open) setOpen(false);
  return (
    <>
      <div className="home-header">
        <div className="home-title-row">
          {title}
          {failed !== null && (
            <Tooltip hint content={t.syncFailedWhy}>
              {() => (
                <button
                  type="button"
                  className="home-title-problem"
                  aria-label={t.syncFailedWhy}
                  aria-expanded={open}
                  aria-controls={panel}
                  onClick={() => setOpen(!open)}
                >
                  <Icon size={18} stroke={2}>
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7.5v5.5M12 16.5v.01" />
                  </Icon>
                </button>
              )}
            </Tooltip>
          )}
        </div>
        {actions}
      </div>
      {children}
      {failed !== null && open && (
        <div id={panel}>
          <SyncFailure failure={{ ...failed, retrying: false }} layout="opened" />
        </div>
      )}
    </>
  );
}

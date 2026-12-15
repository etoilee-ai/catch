import { useCalendarDay } from "../lib/calendarDay";
import { calendarDate } from "../lib/dateTime";
import { defineMessages, useLocale, useMessages } from "../lib/i18n";
import { Button } from "../shared/Button";
import type { messageGroups } from "./LibraryDocument";
import "./LibraryResume.css";

const messages = defineMessages(
  { resumed: "上次读到这里", round: (n: number) => "上次读到第 " + n + " 轮", top: "回到开头" },
  { resumed: "Last read here", round: (n: number) => "Last read at turn " + n, top: "Back to top" },
);
export function LibraryResume({
  first,
  groups,
  toTop,
}: {
  first: number;
  groups: ReturnType<typeof messageGroups> | null;
  toTop: () => void;
}) {
  const t = useMessages(messages),
    locale = useLocale(),
    now = useCalendarDay();
  const selected = groups?.find((group) => group.first === first);
  const turn = selected?.turn;
  const at = selected?.messages[0]?.at;
  return (
    <div className="library-resume">
      <span>
        {at != null && calendarDate(at, locale, now) + " · "}
        {turn ? t.round(turn) : t.resumed}
      </span>
      <Button small variant="ghost" onClick={toTop}>
        {t.top}
      </Button>
    </div>
  );
}

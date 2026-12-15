import { useLocale, useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { SegmentedControl } from "../../../shared/SegmentedControl";
import { messages } from "../messages";
import { windowDates, type Range, type TimeWindow } from "./timeline";

/** The same span choice applies to today's axis and a located conversation's historical axis. */
export function TimelineRange({
  range,
  onChange,
  historical,
}: {
  range: Range;
  onChange: (range: Range) => void;
  historical: boolean;
}) {
  const t = useMessages(messages);
  return (
    <SegmentedControl
      label={t.range}
      value={range}
      onChange={onChange}
      options={[
        { value: "today", label: historical ? t.day : t.today },
        { value: "three", label: historical ? t.historyThreeDays : t.threeDays },
        { value: "week", label: historical ? t.historyWeek : t.week },
      ]}
    />
  );
}

/** Dates and an escape from history stay outside the decorative, aria-hidden ruler. */
export function TimelineHistory({ window, onReset }: { window: TimeWindow | null; onReset: () => void }) {
  const t = useMessages(messages);
  const locale = useLocale();
  if (window === null) return null;
  return (
    <div className="board-history">
      <span role="status">{windowDates(window, locale)}</span>
      <Button small variant="ghost" onClick={onReset}>
        {t.backToToday}
      </Button>
    </div>
  );
}

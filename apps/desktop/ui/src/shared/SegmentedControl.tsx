import { navigateChoice } from "./choiceNavigation";
import { Tooltip } from "./Tooltip";
import "./SegmentedControl.css";

/**
 * One choice among a few views of the same thing, as the design's 天 / 周 / 月, 今天 / 近 3 天 /
 * 近 7 天 and 完整 / 只看我说的: a radio group whose current choice is filled, and choosing another
 * changes the view at once. The design draws three sizes: `wide` is the home chart's 天 / 周 / 月,
 * whose options it pads a little more, and `small` is the one in a panel's header.
 */
export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  size = "regular",
}: {
  label: string;
  options: readonly { value: T; label: string; hint?: string | undefined }[];
  value: T;
  onChange: (value: T) => void;
  size?: "regular" | "wide" | "small";
}) {
  return (
    <div
      className="segmented"
      role="radiogroup"
      aria-label={label}
      onKeyDown={(event) => navigateChoice(event, "radio")}
      data-size={size === "regular" ? undefined : size}
    >
      {options.map((option) => {
        const button = (description?: string) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={option.value === value}
            aria-describedby={description}
            tabIndex={option.value === value ? 0 : -1}
            className="segmented-option"
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
        return option.hint ? (
          <Tooltip key={option.value} hint dismissOnEscape content={option.hint}>
            {button}
          </Tooltip>
        ) : (
          button()
        );
      })}
    </div>
  );
}

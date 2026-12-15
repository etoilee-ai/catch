import { useMessages } from "../../lib/i18n";
import type { MyPrompts } from "../../api";
import { navigateChoice } from "../../shared/choiceNavigation";
import { messages } from "./messages";

export type PromptSection = "all" | "common";

export function PromptTabs({
  data,
  section,
  onChange,
}: {
  data: MyPrompts;
  section: PromptSection;
  onChange: (section: PromptSection) => void;
}) {
  const t = useMessages(messages);
  const sections: PromptSection[] = data.common.length === 0 ? ["all"] : ["common", "all"];
  return (
    <div
      className="prompts-tabs"
      role="tablist"
      aria-label={t.sections}
      onKeyDown={(event) => navigateChoice(event, "tab")}
    >
      {sections.map((tab) => (
        <button
          key={tab}
          type="button"
          role="tab"
          className="prompts-tab"
          aria-selected={section === tab}
          tabIndex={section === tab ? 0 : -1}
          onClick={() => onChange(tab)}
        >
          {t[tab]}
          <span className="prompts-tab-count">
            {tab === "all" ? data.prompts.length : data.common.length}
          </span>
        </button>
      ))}
    </div>
  );
}

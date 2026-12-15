import { useSyncExternalStore } from "react";

import { defineMessages, useMessages } from "../../lib/i18n";
import type { ThemePreference } from "../../lib/theme-preference";
import { Button } from "../../shared/Button";
import { ProblemText } from "../../widgets/ProblemText";

const messages = defineMessages(
  {
    appearance: "外观",
    theme: "主题",
    light: "浅色",
    dark: "深色",
    system: "跟随系统",
    cannotSave: "主题已应用，但没能保存。",
    cannotApplyToWindow: "没能切换窗口的主题。",
    retry: "重试",
  },
  {
    appearance: "Appearance",
    theme: "Theme",
    light: "Light",
    dark: "Dark",
    system: "System",
    cannotSave: "Theme applied, but couldn't be saved.",
    cannotApplyToWindow: "Couldn't change the window theme.",
    retry: "Retry",
  },
);

const options: readonly ThemePreference[] = ["light", "dark", "system"];

export function AppearanceSettings() {
  const t = useMessages(messages);
  const theme = window.catchTheme;
  const { preference, saveError, windowError } = useSyncExternalStore(theme.subscribe, theme.getSnapshot);

  return (
    <>
      <h2 className="settings-subtitle">{t.appearance}</h2>
      <div className="settings-card">
        <div className="settings-row appearance-row">
          <span className="settings-row-main settings-row-name" id="appearance-theme">
            {t.theme}
          </span>
          <div className="appearance-options" role="radiogroup" aria-labelledby="appearance-theme">
            {options.map((option) => (
              <label className="appearance-option" key={option}>
                <input
                  type="radio"
                  name="appearance"
                  checked={option === preference}
                  onChange={() => theme.setPreference(option)}
                />
                {t[option]}
              </label>
            ))}
          </div>
        </div>
      </div>
      {(saveError !== null || windowError !== null) && (
        <ProblemText
          as="div"
          className="settings-actions"
          // The browser's or window's own words, which say nothing in the UI language.
          detail={[saveError, windowError].filter((error) => error !== null).join("\n")}
          action={<Button onClick={() => theme.setPreference(preference)}>{t.retry}</Button>}
        >
          {saveError !== null && (
            <p className="settings-problem" role="alert">
              {t.cannotSave}
            </p>
          )}
          {windowError !== null && (
            <p className="settings-problem" role="alert">
              {t.cannotApplyToWindow}
            </p>
          )}
        </ProblemText>
      )}
    </>
  );
}

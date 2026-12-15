import { useLayoutEffect, useState, type ReactNode } from "react";

import { languageTags, LocaleContext, localeFromLanguage, type LocalePreference } from "./i18n";

const LOCALE_KEY = "catch.interface-language";

function readPreference(): LocalePreference {
  try {
    const saved = localStorage.getItem(LOCALE_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    // The app can still start in the system language if storage is unavailable.
  }
  return "system";
}

export function LocaleProvider({
  systemLanguage,
  children,
}: {
  systemLanguage: string;
  children: ReactNode;
}) {
  const [preference, setPreference] = useState(readPreference);
  const locale = preference === "system" ? localeFromLanguage(systemLanguage) : preference;

  useLayoutEffect(() => {
    document.documentElement.lang = languageTags[locale];
  }, [locale]);

  function savePreference(next: LocalePreference) {
    if (next === "system") localStorage.removeItem(LOCALE_KEY);
    else localStorage.setItem(LOCALE_KEY, next);
    setPreference(next);
  }

  return (
    <LocaleContext value={{ locale, preference, setPreference: savePreference }}>{children}</LocaleContext>
  );
}

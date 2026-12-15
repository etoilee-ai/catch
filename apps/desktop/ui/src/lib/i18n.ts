import { createContext, useContext } from "react";

/** The UI languages (PRD NFR-12). Chinese is the source language: text is written in it first. */
export type Locale = "zh" | "en";
export type LocalePreference = Locale | "system";

/** The language tag for `lang` attributes and `Intl` formatting in each UI language. */
export const languageTags: Record<Locale, string> = { zh: "zh-CN", en: "en" };

/** Any Chinese system language gets the Chinese UI; every other language gets English. */
export function localeFromLanguage(language: string): Locale {
  return language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

/** A message is text, or a function of the values it shows (counts, names, reasons). */
type Message = string | ((...values: never[]) => string);

/**
 * The messages of one module, Chinese first. The English table must have exactly the same keys and
 * functions of the same values, so a missing or stray translation fails type-checking.
 */
export function defineMessages<T extends Record<string, Message>>(zh: T, en: NoInfer<T>): Record<Locale, T> {
  return { zh, en };
}

interface LocaleSettings {
  locale: Locale;
  preference: LocalePreference;
  setPreference: (preference: LocalePreference) => void;
}

export const LocaleContext = createContext<LocaleSettings | null>(null);

export function useLocaleSettings(): LocaleSettings {
  const settings = useContext(LocaleContext);
  if (settings === null) throw new Error("LocaleProvider is required");
  return settings;
}

export function useLocale(): Locale {
  return useLocaleSettings().locale;
}

/** The table of the UI language. */
export function useMessages<T>(messages: Record<Locale, T>): T {
  return messages[useLocale()];
}

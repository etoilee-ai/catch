export type Locale = "zh" | "en";
export const preferenceKey = "catch-website-language";

export function isLocale(value: unknown): value is Locale {
  return value === "zh" || value === "en";
}

export function preferredLocale(languages: readonly string[], saved?: string | null): Locale {
  if (isLocale(saved)) return saved;
  for (const language of languages) {
    const primary = language.toLowerCase().split("-")[0];
    if (isLocale(primary)) return primary;
  }
  return "en";
}

export function languageHref(base: string, locale: Locale, search: string, hash: string): string {
  return `${base}${locale}/${search}${hash}`;
}

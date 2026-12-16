import { languageHref, preferenceKey, preferredLocale } from "../i18n/locale";

export function redirectToPreferredLanguage(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(preferenceKey);
  } catch {
    // Language routing also works when the browser blocks site storage.
  }
  const locale = preferredLocale(navigator.languages, saved);
  location.replace(languageHref(import.meta.env.BASE_URL, locale, location.search, location.hash));
}

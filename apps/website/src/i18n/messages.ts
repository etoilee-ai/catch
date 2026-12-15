import { zh } from "./zh.ts";
import { en } from "./en.ts";
import type { Locale } from "./locale.ts";

export type Messages = { [Key in keyof typeof zh]: string };
export function defineMessages<T extends Record<string, string>>(
  chinese: T,
  english: NoInfer<T>,
): Record<Locale, T> {
  return { zh: chinese, en: english };
}
export const messages = defineMessages(zh, en);

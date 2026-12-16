import { languageHref, isLocale, preferenceKey } from "../i18n/locale.ts";
import { messages } from "../i18n/messages.ts";
import { setupDownloads } from "./downloads.ts";
import { setupDemo, setupPlayback } from "./demo.ts";
import { setupStarfield } from "./starfield.ts";

export function setupSite(): void {
  const hero = document.querySelector<HTMLElement>(".hero")!;
  const t = messages[hero.dataset.locale === "zh" ? "zh" : "en"];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let toastTimeout: ReturnType<typeof setTimeout>;
  async function copy(text: string) {
    const toast = document.querySelector<HTMLElement>("#toast")!;
    try {
      await navigator.clipboard.writeText(text);
      toast.textContent = t.copySuccess;
    } catch {
      toast.textContent = t.copyFailure;
    }
    toast.classList.add("visible");
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => toast.classList.remove("visible"), 2600);
  }

  const languageSwitch = document.querySelector<HTMLAnchorElement>("[data-language-switch]")!;
  const target = languageSwitch.dataset.targetLocale;
  if (isLocale(target)) {
    const updateHref = () => {
      languageSwitch.href = languageHref(import.meta.env.BASE_URL, target, location.search, location.hash);
    };
    updateHref();
    window.addEventListener("hashchange", updateHref);
    languageSwitch.addEventListener("click", () => {
      try {
        localStorage.setItem(preferenceKey, target);
      } catch {
        /* The ordinary language link still navigates when storage is disabled. */
      }
    });
  }

  setupDownloads(t);
  document.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((button) => {
    button.addEventListener("click", () => copy(button.dataset.copy!));
  });
  setupDemo(t);
  setupPlayback(t);
  setupStarfield(reducedMotion);
}

import { languageHref, isLocale, preferenceKey } from "../i18n/locale.ts";
import { messages } from "../i18n/messages.ts";
import { setupDownloads } from "./downloads.ts";
import { setupDemo } from "./demo.ts";
import { setupGallery } from "./gallery.ts";
import { setupStarfield } from "./starfield.ts";

export function setupSite(): void {
  const hero = document.querySelector<HTMLElement>(".hero")!;
  const t = messages[hero.dataset.locale === "zh" ? "zh" : "en"];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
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
  setupNavigation();
  setupDemo(t);
  setupGallery(t);
  setupStarfield(reducedMotion);
  document.documentElement.classList.add("interactive");
}

function setupNavigation() {
  const header = document.querySelector("header")!;
  const menu = header.querySelector("button")!;
  function toggle(open: boolean) {
    header.classList.toggle("open", open);
    menu.setAttribute("aria-expanded", String(open));
  }
  const update = () => header.classList.toggle("scrolled", window.scrollY > 24);
  update();
  window.addEventListener("scroll", update, { passive: true });
  menu.addEventListener("click", (e) => {
    const open = !header.classList.contains("open");
    toggle(open);
    if (open && e.detail === 0)
      header.querySelector<HTMLAnchorElement>("nav a")!.focus({ preventScroll: true });
  });
  document.addEventListener("click", (e) => {
    if (!menu.contains(e.target as Node)) toggle(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && header.classList.contains("open")) {
      toggle(false);
      menu.focus();
    }
  });
  header.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !header.contains(e.relatedTarget as Node)) toggle(false);
  });
  matchMedia("(max-width:840px)").addEventListener("change", () => toggle(false));
  for (const box of document.querySelectorAll<HTMLDialogElement>("dialog")) {
    box.querySelector("[data-close]")!.addEventListener("click", () => box.close());
    box.addEventListener("click", (e) => {
      if (e.target !== box) return;
      const { left, right, top, bottom } = box.getBoundingClientRect();
      if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) box.close();
    });
  }
}

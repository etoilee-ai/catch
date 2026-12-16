import type { Messages } from "../i18n/messages.ts";
import { ordinaryClick } from "./demo.ts";

type Slide = { label: string; alt: string; path: string; title: string; body: string; scene: string };

function setPicture(container: Element, slide: Slide) {
  container.querySelector("source")!.srcset = slide.path + "-m.webp";
  const image = container.querySelector("img")!;
  image.alt = slide.alt;
  image.src = slide.path + ".webp";
}

function controls(box: HTMLDialogElement, step: (offset: number) => void) {
  const prev = box.querySelector<HTMLButtonElement>("[data-prev]")!;
  const next = box.querySelector<HTMLButtonElement>("[data-next]")!;
  prev.onclick = () => step(-1);
  next.onclick = () => step(1);
  box.onkeydown = (e) => {
    if (e.key === "ArrowLeft") prev.click();
    if (e.key === "ArrowRight") next.click();
  };
  return { prev, next };
}

function setupViewer(t: Messages, slides: Slide[]) {
  const box = document.querySelector<HTMLDialogElement>("#gallery")!;
  const area = box.querySelector<HTMLElement>(".viewer")!;
  const image = area.querySelector("img")!;
  const fit = box.querySelector<HTMLButtonElement>(".fit")!;
  let index = 0;
  function show(i: number) {
    index = (i + slides.length) % slides.length;
    const slide = slides[index];
    box.querySelector("b")!.textContent = slide.label + " · " + (index + 1) + " / " + slides.length;
    image.src = slide.path + ".webp";
    image.alt = slide.alt;
    area.classList.remove("enlarged");
    fit.textContent = t.zoom;
    if (!box.open) box.showModal();
    area.scrollTo(0, 0);
  }
  function zoom(x: number, y: number) {
    const large = area.classList.toggle("enlarged");
    fit.textContent = large ? t.fit : t.zoom;
    if (large) area.focus({ preventScroll: true });
    area.scrollLeft = x * image.clientWidth - area.clientWidth / 2;
    area.scrollTop = y * image.clientHeight - area.clientHeight / 2;
  }
  area.addEventListener("keydown", (e) => {
    if (!area.classList.contains("enlarged")) return;
    const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
    const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
    if (!dx && !dy) return;
    e.preventDefault();
    e.stopPropagation();
    area.scrollBy(dx * 64, dy * 64);
  });
  fit.onclick = () => zoom(0.5, 0.4);
  controls(box, (offset) => show(index + offset));
  let drag: { x: number; y: number; left: number; top: number } | undefined;
  let moved = false;
  image.onpointerdown = (e) => {
    moved = false;
    if (e.pointerType !== "mouse" || !area.classList.contains("enlarged")) return;
    drag = { x: e.clientX, y: e.clientY, left: area.scrollLeft, top: area.scrollTop };
    image.setPointerCapture(e.pointerId);
    area.classList.add("drag");
  };
  image.onpointermove = (e) => {
    if (!drag) return;
    const dx = drag.x - e.clientX,
      dy = drag.y - e.clientY;
    if (Math.abs(dx) + Math.abs(dy) > 5) moved = true;
    if (moved) area.scrollTo(drag.left + dx, drag.top + dy);
  };
  image.onlostpointercapture = () => {
    drag = undefined;
    area.classList.remove("drag");
  };
  image.onclick = (e) => {
    if (!moved) zoom(e.offsetX / image.clientWidth, e.offsetY / image.clientHeight);
  };
  return show;
}

function setupPlayback(t: Messages, steps: Slide[]) {
  const box = document.querySelector<HTMLDialogElement>("#demo")!;
  const play = box.querySelector<HTMLButtonElement>("[data-play]")!;
  const meter = box.querySelector<HTMLElement>(".meter")!;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const { prev, next } = controls(box, (offset) => show(index + offset, false));
  const duration = 6800;
  let index = 0;
  let animation: Animation | undefined;
  function playing(on: boolean) {
    const replay = !on && next.disabled;
    play.setAttribute("aria-label", on ? t.pause : replay ? t.replay : t.play);
    play.classList.toggle("playing", on);
    if (on) animation?.play();
    else animation?.pause();
  }
  function show(i: number, auto: boolean) {
    animation?.cancel();
    index = i;
    const step = steps[i];
    setPicture(box, step);
    box.querySelector("h3")!.textContent = step.title;
    box.querySelector("p")!.textContent = step.body;
    box.querySelector(".demotools span")!.textContent = i + 1 + " / " + steps.length;
    prev.disabled = i === 0;
    next.disabled = i === steps.length - 1;
    meter.hidden = motion.matches;
    play.hidden = motion.matches;
    animation = meter.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
      duration,
      fill: "both",
    });
    animation.onfinish = () => {
      if (!box.open) return;
      if (next.disabled) playing(false);
      else show(i + 1, true);
    };
    playing(auto && !motion.matches);
  }
  play.onclick = () => {
    if (animation?.playState === "running") playing(false);
    else if (next.disabled) show(0, true);
    else playing(true);
  };
  document.querySelector<HTMLButtonElement>("[data-demo]")!.onclick = () => {
    box.showModal();
    show(0, true);
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && box.open) playing(false);
  });
  motion.addEventListener("change", () => {
    if (box.open) show(index, false);
  });
  box.addEventListener("close", () => animation?.cancel());
}

export function setupGallery(t: Messages) {
  const gallery = document.querySelector<HTMLElement>(".showcase")!;
  const monitor = gallery.querySelector<HTMLAnchorElement>(".monitor")!;
  const tabs = Array.from(gallery.querySelectorAll<HTMLButtonElement>("[data-tab]"));
  const slides = tabs.map(({ dataset: d, textContent }) => ({
    scene: d.tab!,
    label: textContent!.trim(),
    alt: d.alt!,
    path: d.path!,
    title: d.title!,
    body: d.body!,
  }));
  let selected = 0;
  tabs.forEach((button, i) => {
    button.onclick = () => {
      selected = i;
      gallery.dataset.scene = slides[i].scene;
      setPicture(monitor, slides[i]);
      monitor.href = slides[i].path + ".webp";
      tabs.forEach((tab, n) => tab.setAttribute("aria-pressed", String(n === i)));
    };
  });
  const view = setupViewer(t, slides);
  monitor.onclick = (e) => {
    if (!ordinaryClick(e)) return;
    e.preventDefault();
    view(selected);
  };
  setupPlayback(t, [slides[1], slides[0], slides[2]]);
}

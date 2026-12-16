import { test, expect } from "@playwright/test";

test("root follows browser Chinese variants while explicit language URLs stay put", async ({ browser }) => {
  const context = await browser.newContext({ locale: "zh-TW" });
  const page = await context.newPage();
  await page.goto("/catch/?source=test#find");
  await expect(page).toHaveURL(/\/catch\/zh\/\?source=test#find$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.getByRole("heading", { name: /只记得四个字/ })).toBeVisible();
  await page.goto("/catch/en/");
  await expect(page).toHaveURL(/\/catch\/en\/$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await context.close();
});

test("English browser defaults to English and a manual choice survives a new visit", async ({ page }) => {
  await page.goto("/catch/");
  await expect(page).toHaveURL(/\/catch\/en\/$/);
  await page.goto("/catch/en/?source=test#find");
  await page.getByRole("link", { name: "Switch to Chinese" }).click();
  await expect(page).toHaveURL(/\/catch\/zh\/\?source=test#find$/);
  await page.goto("/catch/");
  await expect(page).toHaveURL(/\/catch\/zh\/$/);
});

test("browser defaults and manual links work when site storage is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Storage.prototype, "getItem", {
      value() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
    Object.defineProperty(Storage.prototype, "setItem", {
      value() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
  });
  await page.goto("/catch/");
  await expect(page).toHaveURL(/\/catch\/en\/$/);
  await page.getByRole("link", { name: "Switch to Chinese" }).click();
  await expect(page).toHaveURL(/\/catch\/zh\/$/);
});

for (const locale of ["zh", "en"] as const) {
  const zh = locale === "zh";
  const path = "/catch/" + locale + "/";
  const decision = zh ? "点下载时再登录" : "sign in when they download";
  const citation = zh ? "首次下载.md · 第 11 行" : "Download.md · Line 11";
  test(`${locale} mobile navigation reaches the localized tools and preserves the section`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path + "?source=test");
    await page.locator(".menu").click();
    const name = zh ? "更多工具" : "More tools";
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page.locator("nav")).toBeHidden();
    const tools = page.getByRole("region", { name });
    await expect(tools.getByRole("heading", { name })).toBeInViewport();
    await expect(tools.locator("h3")).toHaveText(["Agent Doctor", "OpenHoot", "HeyDeer"]);
    await page.locator("[data-language-switch]").click();
    await expect(page).toHaveURL(`/catch/${zh ? "en" : "zh"}/?source=test#tools`);
    await expect(page.locator("#tools h2")).toBeInViewport();
  });
  test(
    locale + " traces the same decision from the hero, Skill example and related document",
    async ({ page }) => {
      await page.goto(path);
      await expect(page.locator("h1")).toContainText(zh ? "不用从头讲" : "Keep going");
      await expect(page.locator(".brand img").first()).toHaveJSProperty("naturalWidth", 128);
      const box = page.locator("#record");
      for (const link of [".note.followup", "#agents .ref"]) {
        await expect(page.locator(link)).toContainText(citation);
        await page.locator(link).click();
        await expect(box.locator(".sheet:visible .line")).toContainText(citation);
        await expect(box.locator(".sheet:visible .line")).toContainText(decision);
        await box.locator('[data-source="doc"]').click();
        await expect(box.locator('[data-record="doc"] .by')).toContainText(zh ? "登录时机.md" : "Sign-in.md");
        await box.locator('[data-source="original"]:visible').click();
        await expect(box.locator('[data-record="original"]')).toBeVisible();
        await page.keyboard.press("Escape");
      }
      await page.locator("[data-guide]").click();
      const guide = page.locator("#guide");
      await expect(guide).toBeVisible();
      const anchor = zh ? "README.zh-CN.md#markdown-会话库与-skill" : "README.md#markdown-and-skill";
      await expect(guide.locator("a")).toHaveAttribute(
        "href",
        "https://github.com/etoilee-ai/catch/blob/main/" + anchor,
      );
      await expect(guide.locator("[data-copy]")).toBeVisible();
      await guide.locator("[data-close]").click();
      await expect(guide).toBeHidden();
    },
  );

  test(locale + " searches the local examples and opens a source with the keyboard", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(path);
    const results = page.locator(".result:visible");
    await expect(results).toHaveCount(3);
    await expect(results.locator("mark")).toHaveCount(3);
    const input = page.locator("#query");
    await input.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.locator('#record [data-record="doc"] .link').click();
    await expect(page.locator("#record .sheet:visible .line")).toContainText(decision);
    await page.keyboard.press("Escape");
    await input.fill("<img src=x onerror=alert(1)>");
    await expect(results).toHaveCount(0);
    await expect(page.locator(".empty")).toBeVisible();
    await expect(page.locator("#results img")).toHaveCount(0);
    await page.locator(".empty button").click();
    await expect(results).toHaveCount(3);
    await page.locator("#clear").click();
    await expect(results).toHaveCount(6);
    await page.locator(".try button").last().click();
    await expect(results).toHaveCount(2);
    await page.locator("summary").first().click();
    await expect(page.locator("details").first()).toHaveAttribute("open", "");
    expect(errors).toEqual([]);
  });

  test(locale + " changes screenshots, zooms and navigates the full-size gallery", async ({ page }) => {
    await page.goto(path);
    for (const scene of ["conversation", "files", "search"]) {
      await page.locator('[data-tab="' + scene + '"]').click();
      const image = page.locator(".monitor img");
      await expect(image).toHaveAttribute("src", "/catch/screens/" + locale + "-" + scene + ".webp");
      await expect(image).toHaveJSProperty("naturalWidth", 2120);
    }
    await page.locator(".monitor").click();
    await page.locator("#gallery .fit").click();
    const viewer = page.locator(".viewer");
    await expect(viewer).toHaveClass(/enlarged/);
    await expect(viewer).toBeFocused();
    const start = await viewer.evaluate((el) => el.scrollLeft);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => viewer.evaluate((el) => el.scrollLeft)).toBeLessThan(start);
    await expect(viewer.locator("img")).toHaveAttribute("src", /search.webp$/);
    await expect(viewer).toHaveClass(/enlarged/);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => viewer.evaluate((el) => el.scrollLeft)).toBe(start);
    await page.locator("#gallery .fit").press("ArrowLeft");
    await expect(page.locator(".viewer img")).toHaveAttribute("src", /files.webp$/);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test(
    locale + " mobile layout keeps localized images, navigation, search and source links usable",
    async ({ page }) => {
      await page.goto(path);
      for (const width of [320, 390, 700, 768, 1024]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(page.locator("[data-language-switch]")).toBeVisible();
        await expect(page.locator("#query")).toBeVisible();
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
          .toBeLessThanOrEqual(0);
        await expect
          .poll(() => page.locator(".monitor img").evaluate((el: HTMLImageElement) => el.currentSrc))
          .toContain(locale + (width <= 700 ? "-search-m.webp" : "-search.webp"));
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".menu").press("Enter");
      await expect(page.locator("nav a").first()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.locator(".menu")).toBeFocused();
      await page.locator(".menu").click();
      await page.locator('nav a[href="#agents"]').click();
      await expect(page).toHaveURL(/#agents$/);
      await expect(page.locator("nav")).toBeHidden();
      await page.locator("#agents .ref").click();
      await expect(page.locator("#record .sheet:visible .line")).toContainText(decision);
    },
  );
}

test("the walkthrough pauses, advances, replays and stops on close", async ({ page }) => {
  await page.goto("/catch/zh/");
  await page.locator("[data-demo]").click();
  const demo = page.locator("#demo");
  const play = demo.locator("[data-play]");
  await expect(demo.locator("img")).toHaveAttribute("src", /conversation.webp$/);
  await play.click();
  await expect(play).toHaveAccessibleName("播放");
  await play.click();
  await expect(play).toHaveAccessibleName("暂停");
  await demo.locator(".meter").evaluate((el) => el.getAnimations()[0].finish());
  await expect(demo.locator("img")).toHaveAttribute("src", /search.webp$/);
  await demo.locator("[data-next]").click();
  await expect(demo.locator("img")).toHaveAttribute("src", /files.webp$/);
  await expect(play).toHaveAccessibleName("重新播放");
  await play.click();
  await expect(demo.locator("img")).toHaveAttribute("src", /conversation.webp$/);
  await demo.locator("[data-close]").click();
  await expect(demo).toBeHidden();
  await expect.poll(() => demo.locator(".meter").evaluate((el) => el.getAnimations().length)).toBe(0);
});

test("reduced motion leaves the walkthrough under manual control", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/catch/en/");
  await page.locator("[data-demo]").click();
  await expect(page.locator("#demo [data-play]")).toBeHidden();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#demo img")).toHaveAttribute("src", /search.webp$/);
});

test("both translated pages remain readable without JavaScript", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.setViewportSize({ width: 320, height: 790 });
  await page.goto("/catch/");
  await page.locator('a[lang="en"]').click();
  for (const locale of ["en", "zh"]) {
    await expect(page.locator("html")).toHaveAttribute("lang", locale === "en" ? "en" : "zh-CN");
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator("[data-demo]")).toBeHidden();
    await expect(page.locator(".tabs")).toBeHidden();
    await expect(page.locator(".result:visible")).toHaveCount(3);
    await expect(page.locator("#agents .ref")).toBeVisible();
    await expect(page.locator("#tools a")).toHaveCount(4);
    await expect(page.locator(".nav-download")).toHaveAttribute(
      "href",
      "https://github.com/etoilee-ai/catch",
    );
    await expect(page.locator('a[href*="/releases/download/"]')).toHaveCount(0);
    if (locale === "en") await page.getByRole("link", { name: "Switch to Chinese" }).click();
  }
  await context.close();
});

for (const locale of ["zh", "en"]) {
  test(`${locale} defaults to public source links without a configured release`, async ({ page }) => {
    await page.goto(`/catch/${locale}/`);
    for (const link of await page.locator("[data-download]").all())
      await expect(link).toHaveAttribute("href", "https://github.com/etoilee-ai/catch");
    await expect(page.locator("footer a[href$='/releases']")).toHaveCount(1);
    await expect(page.locator('a[href*="/releases/download/"], #download-dialog')).toHaveCount(0);
  });
}

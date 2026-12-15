import { test, expect } from "@playwright/test";

test("root follows browser Chinese variants while explicit language URLs stay put", async ({ browser }) => {
  const context = await browser.newContext({ locale: "zh-TW" });
  const page = await context.newPage();
  await page.goto("/?source=test#find");
  await expect(page).toHaveURL(/\/zh\/\?source=test#find$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.getByRole("heading", { name: "上次的成果， 这次的起点。" })).toBeVisible();
  await page.goto("/en/");
  await expect(page).toHaveURL(/\/en\/$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await context.close();
});

test("English browser defaults to English and a manual choice survives a new visit", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/en\/$/);
  await page.goto("/en/?source=test#find");
  await page.getByRole("link", { name: "Switch to Chinese" }).click();
  await expect(page).toHaveURL(/\/zh\/\?source=test#find$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/zh\/$/);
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
  await page.goto("/");
  await expect(page).toHaveURL(/\/en\/$/);
  await page.getByRole("link", { name: "Switch to Chinese" }).click();
  await expect(page).toHaveURL(/\/zh\/$/);
});

for (const locale of ["zh", "en"] as const) {
  test(`${locale} links the agent demo to the Markdown and Skill guide`, async ({ page }) => {
    await page.goto(`/${locale}/`);
    const guide =
      locale === "zh" ? "README.zh-CN.md#markdown-会话库与-skill" : "README.md#markdown-and-skill";
    const section = page.locator("#agents");
    await expect(section.getByRole("link")).toHaveAttribute(
      "href",
      `https://github.com/etoilee-ai/catch/blob/main/${guide}`,
    );
    await expect(section.locator(".agent-step")).toContainText("Markdown + Skill");
  });

  test(`${locale} demo supports search, empty results and tabs`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/${locale}/`);
    const results = page.locator("#demo-results");
    await expect(results.locator("article")).toHaveCount(3);
    await page.locator("#tab-search").click();
    await expect(results.locator("article")).toHaveCount(1);
    await expect(results.locator("mark")).toBeVisible();
    await expect(page.locator("#results-title")).toHaveText(
      locale === "zh" ? "找到 1 次相关对话" : "Found 1 related conversation",
    );
    await page.locator("#demo-query").fill("<img src=x onerror=alert(1)>");
    await expect(results.locator("article")).toHaveCount(0);
    await expect(results.locator(".empty-result")).toBeVisible();
    await expect(results.locator("img")).toHaveCount(0);
    await page.locator("#tab-files").click();
    await expect(results.locator("article h3").first()).toHaveText(/\.html$/);
    await page.locator("#tab-files").press("ArrowRight");
    await expect(page.locator("#tab-prompts")).toHaveAttribute("aria-selected", "true");
    await expect(results.getByRole("button")).toHaveCount(3);
    await page.locator("summary").first().click();
    await expect(page.locator("details").first()).toHaveAttribute("open", "");
    expect(errors).toEqual([]);
  });

  test(`${locale} fits mobile without hiding the language or search controls`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/${locale}/`);
    await expect(page.locator("[data-language-switch]")).toBeVisible();
    await expect(page.locator("#demo-query")).toBeVisible();
    await page.locator("#tab-search").click();
    await expect(page.locator("#demo-results article")).toHaveCount(1);
    const overflows = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflows).toBe(false);
  });
}

test("both translated pages remain readable without JavaScript", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/en/");
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.locator("#find h2")).toBeVisible();
  await expect(page.locator(".hero-actions [data-download]")).toHaveAttribute(
    "href",
    "https://github.com/etoilee-ai/catch",
  );
  await expect(page.locator('a[href*="/releases/download/"]')).toHaveCount(0);
  await page.getByRole("link", { name: "Switch to Chinese" }).click();
  await expect(page).toHaveURL(/\/zh\/$/);
  await context.close();
});

for (const locale of ["zh", "en"]) {
  test(`${locale} defaults to public source links without a configured release`, async ({ page }) => {
    await page.goto(`/${locale}/`);
    for (const link of await page.locator("[data-download]").all())
      await expect(link).toHaveAttribute("href", "https://github.com/etoilee-ai/catch");
    await expect(page.locator("footer a[href$='/releases']")).toHaveCount(1);
    await expect(page.locator('a[href*="/releases/download/"], #download-dialog')).toHaveCount(0);
  });
}

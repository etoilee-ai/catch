import { test, expect } from "@playwright/test";

test("root follows browser Chinese variants while explicit language URLs stay put", async ({ browser }) => {
  const context = await browser.newContext({ locale: "zh-TW" });
  const page = await context.newPage();
  await page.goto("/catch/?source=test#find");
  await expect(page).toHaveURL(/\/catch\/zh\/\?source=test#find$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.getByRole("heading", { name: "还记得哪一句？" })).toBeVisible();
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
  test(`${locale} follows a Skill citation to the exact library entry`, async ({ page }) => {
    await page.goto(`/catch/${locale}/`);
    await expect(page.locator("h1")).toContainText(locale === "zh" ? "Agent 也能查" : "within reach");
    await expect(page.locator(".brand img").first()).toHaveJSProperty("naturalWidth", 128);
    await page.locator(".tree-item").last().click();
    await expect(page.locator('[data-page="copy"]')).toBeVisible();
    await page.locator(".hero-actions a").click();
    await expect(page).toHaveURL(/#agents$/);
    const guide =
      locale === "zh" ? "README.zh-CN.md#markdown-会话库与-skill" : "README.md#markdown-and-skill";
    await expect(page.locator("#agents .agent-copy a")).toHaveAttribute(
      "href",
      `https://github.com/etoilee-ai/catch/blob/main/${guide}`,
    );
    await page.locator(".cite").click();
    await expect(page).toHaveURL(/#library$/);
    await expect(page.locator('[data-page="home"]')).toBeVisible();
    await expect(page.locator(".pagebody:visible mark")).toHaveText(
      await page.locator(".citation mark").innerText(),
    );
  });

  test(`${locale} searches only examples and opens the original prompt`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`/catch/${locale}/`);
    const results = page.locator("#demo-results article:visible");
    await expect(results).toHaveCount(1);
    await expect(results.locator("mark")).toBeVisible();
    await results.getByRole("button", { name: "homepage.tsx" }).press("Enter");
    await expect(page.locator("#tab-files")).toBeChecked();
    await page.locator(".file .ref").click();
    await expect(page.locator('[data-page="layout"]')).toBeVisible();
    await page.locator(".switches label").first().click();
    const query = page.locator("#demo-query");
    await query.fill("<img src=x onerror=alert(1)>");
    await expect(results).toHaveCount(0);
    await expect(page.locator(".empty-result")).toBeVisible();
    await expect(page.locator("#demo-results img")).toHaveCount(0);
    await query.fill("");
    await expect(results).toHaveCount(3);
    await page.locator("#tab-search").press("ArrowRight");
    await page.locator("#tab-files").press("ArrowRight");
    await expect(page.locator("#tab-prompts")).toBeChecked();
    await expect(page.locator(".prompt button")).toBeVisible();
    await page.locator(".prompt .ref").click();
    await expect(page.locator('[data-page="copy"]')).toBeVisible();
    await page.locator("summary").first().click();
    await expect(page.locator("details").first()).toHaveAttribute("open", "");
    expect(errors).toEqual([]);
  });

  test(`${locale} mobile picker, files and citations stay in sync`, async ({ page }) => {
    await page.goto(`/catch/${locale}/`);
    for (const width of [320, 390, 700]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.locator("[data-language-switch]")).toBeVisible();
      const picker = page.locator(".doc-pick select");
      await picker.selectOption("copy");
      await expect(page.locator('[data-page="copy"]')).toBeVisible();
      await page.locator(".cite").click();
      await expect(picker).toHaveValue("home");
      await expect(page.locator("#demo-query")).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(0);
    }
  });
}

test("both translated pages remain readable without JavaScript", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.setViewportSize({ width: 320, height: 790 });
  await page.goto("/catch/");
  await page.locator('a[lang="en"]').click();
  await expect(page.locator(".doc-pick")).toBeHidden();
  await expect(page.locator(".pagebody:visible")).toHaveCount(1);
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.locator("#find h2")).toBeVisible();
  await expect(page.locator(".nav-download")).toHaveAttribute("href", "https://github.com/etoilee-ai/catch");
  await expect(page.locator('a[href*="/releases/download/"]')).toHaveCount(0);
  await page.getByRole("link", { name: "Switch to Chinese" }).click();
  await expect(page).toHaveURL(/\/catch\/zh\/$/);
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

import { test, expect, type Page } from "@playwright/test";
import { releaseFor } from "../../src/downloads/release.ts";

test.use({ baseURL: "http://127.0.0.1:4872" });
const release = releaseFor("0.2.0")!;

async function platform(page: Page, systemValue: string, chipValue?: string, denyHints = false) {
  await page.addInitScript(
    ({ system, chip, denied }) => {
      Object.defineProperty(navigator, "platform", { get: () => system });
      Object.defineProperty(navigator, "maxTouchPoints", { get: () => (system === "iPad" ? 5 : 0) });
      Object.defineProperty(navigator, "userAgent", {
        get: () => (system === "iPad" ? "Mozilla Macintosh Intel Mac OS X" : system),
      });
      Object.defineProperty(navigator, "userAgentData", {
        get: () => ({
          platform: system === "iPad" ? "MacIntel" : system,
          getHighEntropyValues: async () => {
            if (denied) throw new Error("Hints denied");
            return { architecture: chip, bitness: chip ? "64" : undefined };
          },
        }),
      });
    },
    { system: systemValue, chip: chipValue, denied: denyHints },
  );
}

for (const locale of ["zh", "en"] as const) {
  test(`${locale} keeps external tool links separate from Catch downloads`, async ({ page }) => {
    await page.goto(`/catch/${locale}/`);
    const external = await page.locator("a[href]").evaluateAll((links: HTMLAnchorElement[]) =>
      links
        .filter((link) => link.origin !== location.origin)
        .map((link) => ({
          href: link.href,
          tool: Boolean(link.closest("#tools")),
        })),
    );
    for (const link of external.filter((item) => !item.tool)) {
      expect(link.href).toMatch(/^https:\/\/github\.com\/etoilee-ai\/catch(\/|$)/);
    }
    const maintenance = "https://github.com/etoilee-ai/agent-cli-maintenance";
    expect(external.filter((item) => item.tool).map((link) => link.href)).toEqual([
      maintenance,
      "https://github.com/etoilee-ai/openhoot",
      "https://heydeer.ai/",
      maintenance,
    ]);
    await expect(
      page.locator(".closing").getByRole("link", {
        name: locale === "zh" ? "其他版本" : "Other versions",
        exact: true,
      }),
    ).toHaveCount(0);
    const footerDownload = page.locator('footer a[href="#downloads"]');
    await footerDownload.click();
    await expect(page).toHaveURL(/#downloads$/);
    await expect(page.locator('#downloads a[href$=".dmg"]')).toHaveCount(2);
  });

  for (const section of [".nav", ".hero-actions", ".closing"]) {
    for (const [chip, key] of [
      ["arm", "arm64"],
      ["x86", "x64"],
    ] as const) {
      test(`${locale} ${section} Mac ${chip} downloads its installer without a chooser`, async ({ page }) => {
        await platform(page, "MacIntel", chip);
        await page.goto(`/catch/${locale}/`);
        const primary = page.locator(`${section} [data-download]`);
        await expect(primary).toHaveAttribute("href", release.mac[key]);
        await expect(page.locator("[data-download]")).toHaveCount(3);
        for (const link of await page.locator("[data-download]").all()) {
          await expect(link).toHaveAttribute("href", release.mac[key]);
        }
        await expect(page.locator(".closing .download-meta")).toContainText(release.version);
        // Test navigation to the exact installer without downloading a 100 MB binary in CI.
        await page.route(release.mac[key], (route) =>
          route.fulfill({
            contentType: "text/html",
            body: "<title>Installer response</title>",
          }),
        );
        const request = page.waitForRequest(release.mac[key]);
        await primary.click();
        expect((await request).url()).toBe(release.mac[key]);
        await expect(page).toHaveURL(release.mac[key]);
      });
    }

    test(`${locale} ${section} Mac without reliable hints asks only for the chip`, async ({ page }) => {
      await platform(page, "MacIntel", undefined, true);
      if (section === ".closing") await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/catch/${locale}/`);
      await page.locator(`${section} [data-download]`).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.locator("a")).toHaveCount(2);
      await expect(dialog.locator("a").first()).toHaveAttribute("href", release.mac.arm64);
      await expect(dialog.locator("a").last()).toHaveAttribute("href", release.mac.x64);
      await expect(dialog).not.toContainText("Windows");
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await page.locator('footer a[href="#downloads"]').click();
      await expect(page).toHaveURL(/#downloads$/);
      await expect(page.locator("#downloads a[href$='.dmg']")).toHaveCount(2);
    });
  }

  test(`${locale} Windows links to the same x64 installer from every download entry`, async ({ page }) => {
    await platform(page, "Win32");
    await page.goto(`/catch/${locale}/`);
    const label = locale === "zh" ? "下载 Windows Beta · x64" : "Download Windows Beta · x64";
    const installer = release.windows;
    if (!installer) throw new Error("Expected a Windows installer in the selected release");
    for (const selector of [".nav-download", ".hero-actions [data-download]", ".closing [data-download]"]) {
      const link = page.locator(selector);
      await expect(link).toHaveText(label);
      await expect(link).toHaveAttribute("href", installer);
    }
    const listed = page.locator('#downloads .installers a[href$=".exe"]');
    await expect(listed).toHaveAccessibleName(label);
    await expect(listed).toHaveAttribute("href", installer);
    await expect(page.locator("#downloads .release-status").first()).toContainText("Windows Beta");
    await expect(page.locator(".closing-platforms")).toContainText("Windows Beta");
    await expect(page.locator(".closing .download-meta")).toHaveText(`v${release.version}`);
    await expect(page.locator("#downloads")).toContainText(locale === "zh" ? "未签名" : "unsigned");
    await expect(page.locator("#downloads")).toContainText("SmartScreen");
    await expect(page.getByRole("dialog")).not.toBeVisible();
  });

  test(`${locale} iPad desktop mode points visitors to a computer`, async ({ page }) => {
    await platform(page, "iPad");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/catch/${locale}/`);
    const primary = page.locator(".nav [data-download]");
    await expect(primary).toHaveText(locale === "zh" ? "在电脑上下载" : "Download on a computer");
    await primary.click();
    await expect(page).toHaveURL(/#downloads$/);
    await expect(page.getByRole("dialog")).not.toBeVisible();
    for (const width of [320, 390, 701, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(0);
      await expect(page.locator(".nav-download")).toBeInViewport();
    }
  });
}

test("unknown desktop falls back to the static installer list", async ({ page }) => {
  await platform(page, "Linux x86_64");
  await page.goto("/catch/en/");
  await page.locator(".nav [data-download]").click();
  await expect(page).toHaveURL(/#downloads$/);
  await expect(page.getByRole("dialog")).not.toBeVisible();
});

test("Mac-only release never offers Windows or substitutes an older version", async ({ page }) => {
  await platform(page, "Win32");
  await page.goto("http://127.0.0.1:4897/catch/en/");
  await expect(page.locator(".nav-download")).toHaveText("Windows download unavailable");
  for (const width of [841, 1051, 1280, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    await expect
      .poll(() =>
        page.locator("nav").evaluate((nav) => {
          const actions = nav.nextElementSibling!;
          return actions.getBoundingClientRect().left - nav.getBoundingClientRect().right;
        }),
      )
      .toBeGreaterThan(0);
  }
  await page.locator(".nav-download").click();
  await expect(page).toHaveURL(/#downloads$/);
  await expect(page.locator("#downloads .installers a")).toHaveCount(2);
  await expect(page.locator('a[href$=".exe"]')).toHaveCount(0);
  await expect(page.locator(".closing-platforms")).not.toContainText("Windows");
});

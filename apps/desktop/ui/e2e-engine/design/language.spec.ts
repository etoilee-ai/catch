import { previewSamples } from "./sample";
import { expect, test } from "./test";

const zh = {
  lang: "zh-CN",
  title: "Catch",
  settings: "设置",
  sections: "设置的分类",
  general: "通用",
  language: "界面语言",
  option: "简体中文",
  back: "返回",
  copy: "复制上下文",
};
const en = {
  lang: "en",
  title: "Catch",
  settings: "Settings",
  sections: "Settings sections",
  general: "General",
  language: "Interface language",
  option: "English",
  back: "Back",
  copy: "Copy context",
};

for (const [systemLocale, system, chosen] of [
  ["zh-CN", zh, en],
  ["en-US", en, zh],
] as const) {
  test.describe(`system language ${systemLocale}`, () => {
    test.use({ locale: systemLocale });

    test("changes the interface in place, remembers the choice, and can follow the system again", async ({
      page,
    }) => {
      const document = page.locator("html");
      await page.goto("/");
      await expect(document).toHaveAttribute("lang", system.lang);
      await expect(page).toHaveTitle(system.title);
      await page.getByRole("button", { name: previewSamples.playgroundProject, exact: true }).click();
      await expect(page.getByRole("heading", { name: previewSamples.playgroundProject })).toBeVisible();
      await page.getByRole("button", { name: system.settings, exact: true }).click();

      const systemPicker = page.getByRole("combobox", { name: system.language });
      await expect(systemPicker).toHaveValue("system");
      await systemPicker.selectOption({ label: chosen.option });
      await expect(document).toHaveAttribute("lang", chosen.lang);
      await expect(page).toHaveTitle(chosen.title);
      await expect(page.getByRole("heading", { name: chosen.general })).toBeVisible();
      await expect(page.getByRole("navigation", { name: chosen.sections })).toBeVisible();
      await page.getByRole("button", { name: chosen.back, exact: true }).click();
      await expect(page.getByRole("heading", { name: previewSamples.playgroundProject })).toBeVisible();
      await expect(page.getByRole("button", { name: chosen.copy })).toBeVisible();

      await page.reload();
      await expect(document).toHaveAttribute("lang", chosen.lang);
      await expect(page).toHaveTitle(chosen.title);
      await page.getByRole("button", { name: chosen.settings, exact: true }).click();
      const chosenPicker = page.getByRole("combobox", { name: chosen.language });
      await expect(chosenPicker.locator("option:checked")).toHaveText(chosen.option);
      await chosenPicker.selectOption("system");
      await expect(systemPicker).toHaveValue("system");
      await expect(document).toHaveAttribute("lang", system.lang);

      await page.reload();
      await expect(document).toHaveAttribute("lang", system.lang);
      await expect(page).toHaveTitle(system.title);
      await expect(page.getByRole("button", { name: system.settings, exact: true })).toBeVisible();
    });
  });
}

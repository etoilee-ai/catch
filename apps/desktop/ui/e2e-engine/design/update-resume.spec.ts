import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { devServerClient } from "../dev-server";
import { composer, continueHere } from "../support/chat";
import { codexSessions, openStreamingConversation } from "./sample";
import { designPort, expect, homeDir, startOver, test } from "./test";

for (const manual of [false, true]) {
  test(`shared updater restores the original session and draft after ${manual ? "failed verification and manual recheck" : "automatic upgrade"}`, async ({
    page,
  }) => {
    test.skip(process.platform === "win32", "This fixture uses the Unix standalone launcher layout");
    await startOver({ start: "cli-maintenance" });
    const home = await homeDir();
    const config = join(home, ".codex");
    const install = join(config, "packages/standalone");
    const launcher = join(home, ".local/bin/codex");
    const bundle = join(home, "../resources/agents");
    await mkdir(bundle, { recursive: true });
    await symlink(process.execPath, join(bundle, "codex-node"));
    await copyFile(new URL("./maintenance-peer.mjs", import.meta.url), join(bundle, "codex-acp.mjs"));
    const draft = "保留未发送草稿\nsecond line";
    let prompts = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/chatPrompt")) prompts++;
    });
    await page.goto("/");
    await openStreamingConversation(page);
    const history = page
      .getByRole("group", { name: "对话记录" })
      .getByText(/超过 50MB 的会话文件不要一次读进内存/)
      .first();
    await expect(history).toBeVisible();
    await continueHere(page);
    const input = composer(page);
    await input.fill(draft);
    await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
    await page.getByRole("menuitem", { name: "关闭连接" }).click();
    const resume = page.getByRole("button", { name: "接着做", exact: true });
    await expect(resume).toBeEnabled();
    // The view closes before the ACP child has exited. Wait for Catch to release update admission.
    const engine = devServerClient(designPort);
    await expect
      .poll(() => engine.call("chatCliUpdatePlan", { agent: "codex" }))
      .toMatchObject({
        automatic: true,
        blocked: null,
        commands: [{ method: "native" }],
      });
    // An older installation becomes active after the initial connection. Keep its launcher stable.
    await symlink("releases/0.169.0", join(install, "old"));
    await rename(join(install, "old"), join(install, "current"));
    if (manual) await writeFile(join(install, "keep-old"), "");
    await resume.click();
    await expect(page.getByRole("heading", { name: "需要更新 Codex CLI" })).toBeVisible();
    await page.getByRole("button", { name: "更新并继续" }).click();
    if (manual) {
      const failure = page.getByRole("alert");
      await expect(failure).toContainText("当前版本仍无法用于对话");
      await failure.getByRole("button", { name: "详情" }).click();
      await expect(page.getByText(/CLI 0\.169\.0 is too old.*0\.173\.0/)).toBeVisible();
      await expect(history).toBeVisible();
      await page.getByRole("button", { name: "手动更新", exact: true }).click();
      await expect(page.locator(".cli-update-command code")).toHaveText(
        `env CODEX_HOME='${config}' '${launcher}' 'update'`,
      );
      const checked = page.waitForResponse((response) => response.url().endsWith("/api/chatCapabilities"));
      await page.getByRole("button", { name: "检查并继续" }).click();
      expect((await (await checked).json()).ok).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agent: "codex", available: false, setup_issue: "old_cli" }),
        ]),
      );
      await expect(page.getByRole("heading", { name: "需要更新 Codex CLI" })).toBeVisible();
      await rm(join(install, "keep-old"));
      execFileSync(launcher, ["update"], { env: { CODEX_HOME: config } });
      await page.getByRole("button", { name: "检查并继续" }).click();
    }
    await expect(input).toBeEditable();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(draft);
    await expect(history).toBeVisible();
    expect(await readlink(join(install, "current"))).toBe("releases/0.174.0");
    expect((await readFile(join(install, "attempts"), "utf8")).trim().split("\n")).toEqual(
      manual ? ["update", "update"] : ["update"],
    );
    const events = (await readFile(join(config, "maintenance-acp.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { method: string; session?: string });
    expect(events.filter((e) => e.method === "session/resume").map((e) => e.session)).toEqual([
      codexSessions.streaming,
      codexSessions.streaming,
    ]);
    expect(events.filter((e) => ["session/new", "session/prompt"].includes(e.method))).toEqual([]);
    expect(prompts).toBe(0);
  });
}

test("a replaced CLI requires a new explicit confirmation before the shared updater runs", async ({
  page,
}) => {
  test.skip(process.platform === "win32", "This fixture uses the Unix standalone launcher layout");
  await startOver({ start: "cli-maintenance" });
  const home = await homeDir();
  const config = join(home, ".codex");
  const install = join(config, "packages/standalone");
  await symlink("releases/0.169.0", join(install, "old"));
  await rename(join(install, "old"), join(install, "current"));
  const bundle = join(home, "../resources/agents");
  await mkdir(bundle, { recursive: true });
  await symlink(process.execPath, join(bundle, "codex-node"));
  await copyFile(new URL("./maintenance-peer.mjs", import.meta.url), join(bundle, "codex-acp.mjs"));
  const updates: string[] = [];
  let prompts = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/chatPrompt")) prompts++;
    if (request.url().endsWith("/api/chatUpdateCli")) {
      updates.push((request.postDataJSON() as { planId: string }).planId);
    }
  });
  await page.goto("/");
  await openStreamingConversation(page);
  const update = page.getByRole("button", { name: "更新并继续" });
  await expect(update).toBeEnabled();
  const selected = join(install, "releases/0.169.0/codex");
  await copyFile(selected, `${selected}.replacement`);
  await rename(`${selected}.replacement`, selected);
  const replanned = page.waitForResponse((response) => response.url().endsWith("/api/chatCliUpdatePlan"));
  await update.click();
  await expect(page.getByRole("alert")).toContainText("更新计划已变化");
  await replanned;
  expect(updates).toHaveLength(1);
  await expect(stat(join(install, "attempts"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(update).toBeEnabled();
  await update.click();
  await expect(composer(page)).toBeEditable();
  expect(updates).toHaveLength(2);
  expect(updates[0]).not.toBe(updates[1]);
  expect((await readFile(join(install, "attempts"), "utf8")).trim()).toBe("update");
  expect(prompts).toBe(0);
});

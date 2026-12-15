// PATH management stays available to development tools over the isolated server, outside settings.
import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TerminalCommand } from "../../src/api";
import { call, expect, homeDir, test } from "./test";

async function terminal() {
  return (await call("terminalCommand")) as TerminalCommand;
}

test("the hidden command still removes only its own link", async ({ page }) => {
  await page.goto("/");
  const bin = join(await homeDir(), "usr", "local", "bin");
  const { command, state } = await terminal();
  expect(state.kind).toBe("absent");
  await call("addTerminalCommand");
  expect((await terminal()).state.kind).toBe("added");
  expect((await lstat(join(bin, command))).isSymbolicLink()).toBe(true);
  await writeFile(join(bin, "theirs"), "#!/bin/sh\n");
  await call("removeTerminalCommand");
  expect((await terminal()).state.kind).toBe("absent");
  expect(await readdir(bin)).toEqual(["theirs"]);
});

test("leaves a file of the command's name that is not Catch's", async ({ page }) => {
  await page.goto("/");
  const bin = join(await homeDir(), "usr", "local", "bin");
  const { command } = await terminal();
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, command), "#!/bin/sh\necho mine\n");
  expect((await terminal()).state.kind).toBe("taken");
  expect((await lstat(join(bin, command))).isFile()).toBe(true);
});

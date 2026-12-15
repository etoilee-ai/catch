// A step the writer reports stuck on (the `stall` fault) is said in the problem bar beside what was
// read, with how long, what the user can do and that their change waits; it goes once the step ends.
import { expect, setFaults, startOver, test } from "./test";

test("a stuck sync step says where, for how long and what to do, and goes when it ends", async ({ page }) => {
  await startOver({ faults: { stall: "read" } });
  await page.goto("/");
  const notice = page.getByRole("alert").filter({ hasText: /^同步卡在/ });
  await expect(notice).toHaveText(
    "同步卡在“读取 Claude Code 的会话文件”这一步，已经 3 分钟。请确认会话和项目所在的磁盘或文件夹能打开；" +
      "一直没有进展就退出 Catch 再重新打开。你的修改会在这一步结束后保存。",
  );
  await setFaults({});
  await expect(notice).toHaveCount(0);
});

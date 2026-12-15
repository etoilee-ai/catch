import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { inputs, seal, verifiedRelease } from "./candidate.ts";
import { targets, type Target } from "./targets.ts";

const [command, folder, target] = process.argv.slice(2);
const expected = inputs(process.env);
if (command === "seal" && folder && targets.includes(target as Target)) {
  const report = process.env.CATCH_SMOKE_REPORT;
  if (!report) throw new Error("Missing CATCH_SMOKE_REPORT");
  copyFileSync(report, join(folder, "smoke-report.json"));
  await seal(folder, target as Target, expected, process.env.CATCH_RELEASE_NOTES ?? "");
} else if (command === "candidates" && folder) {
  await verifiedRelease(folder, process.env);
} else {
  throw new Error(
    `Usage: run.ts seal <folder> <target> | candidates <folder>; targets: ${targets.join(", ")}`,
  );
}

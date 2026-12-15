import { appendFileSync } from "node:fs";

const env = process.env;
const attempts = [env.CATCH_MACOS_AARCH64_ATTEMPT, env.CATCH_MACOS_X86_64_ATTEMPT];
if (env.CATCH_BUILD_WINDOWS === "true") attempts.push(env.CATCH_WINDOWS_ATTEMPT);
else if (env.CATCH_BUILD_WINDOWS !== "false") throw new Error("Missing Windows build selection");
const attempt = attempts[0];
if (
  !attempt ||
  !/^[1-9][0-9]*$/u.test(attempt) ||
  !Number.isSafeInteger(Number(attempt)) ||
  Number(attempt) > Number(env.GITHUB_RUN_ATTEMPT) ||
  !Number.isSafeInteger(Number(env.GITHUB_RUN_ATTEMPT)) ||
  attempts.some((value) => value !== attempt)
) {
  throw new Error(
    "All selected packages must come from one completed build attempt; see docs/release.md for recovery",
  );
}
if (!env.GITHUB_OUTPUT) throw new Error("Missing GITHUB_OUTPUT");
appendFileSync(env.GITHUB_OUTPUT, `attempt=${attempt}\n`);

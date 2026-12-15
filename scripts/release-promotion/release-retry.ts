import type { ReleaseSource } from "./release-plan.ts";
import type { Execute } from "./notes-data.ts";

/** No saved inputs can be replaced: prove resolution never ran in any earlier attempt. */
export async function earlierGatesSkippedInputs(
  source: ReleaseSource,
  attempt: number,
  execute: Execute,
): Promise<boolean> {
  for (let previous = 1; previous < attempt; previous++) {
    const pages = JSON.parse(
      await execute("gh", [
        "api",
        "--paginate",
        "--slurp",
        `repos/${source.repository}/actions/runs/${source.runId}/attempts/${previous}/jobs?per_page=100`,
      ]),
    ) as {
      jobs?: {
        name: string;
        run_id: number;
        run_attempt: number;
        head_sha: string;
        steps?: { name: string; conclusion: string }[];
      }[];
    }[];
    if (!Array.isArray(pages) || !pages.length || pages.some((page) => !Array.isArray(page?.jobs)))
      return false;
    const jobs = pages
      .flatMap((page) => page.jobs!)
      .filter((job) => job.name === "Require a checked main commit");
    const job = jobs[0];
    if (
      jobs.length !== 1 ||
      job.run_id !== Number(source.runId) ||
      job.run_attempt !== previous ||
      job.head_sha !== source.sha ||
      !Array.isArray(job.steps)
    )
      return false;
    const gates = job.steps.filter((step) => step.name === "Check CI for this commit");
    const inputs = job.steps.filter(
      (step) => step.name === "Resolve the version and release notes, retaining them on retries",
    );
    if (
      gates.length !== 1 ||
      gates[0].conclusion !== "failure" ||
      inputs.length !== 1 ||
      inputs[0].conclusion !== "skipped"
    )
      return false;
  }
  return attempt > 1;
}

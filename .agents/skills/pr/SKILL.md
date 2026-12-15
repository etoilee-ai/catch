---
name: pr
description: Take a change in the Catch v1 repository from branch to merge — branch naming, running `cargo xtask check`, writing the pull request description, stacked pull requests, resolving conflicts in lockfiles and generated files by regenerating, and what merging requires. Use before the first commit of any change and whenever opening, updating or merging a pull request here.
---

# Pull requests in Catch v1

## Start

1. `git fetch origin && git switch -c <name>/<topic> origin/main` (for a stacked change, branch from
   the pull request below it instead).
2. Read `AGENTS.md`, the `AGENTS.md` files on the path of what you will change, and ADR-0001 if you
   touch sources, storage or project grouping.
3. Run `pnpm install` once per clone: it enables `.githooks`, which check file and TypeScript
   function size before every commit and merge. Before adding to a long function or file, run
   `pnpm check:size`: it names changed functions near the 150-line limit. Split those first rather
   than after a failed check.

## Before every push

Run focused tests as you work. After committing, run `pnpm check:local` (default base
`origin/main`) or `pnpm check:local --base <lower-branch>` for a stack. Check the exit status.
Use `--plan` for a preview only and `--full` to force the workspace and desktop UI suites.
Do not repeat checks already covered by this command. Run any relevant script, browser or
design checks separately. CI still checks the complete PR diff.

Install Rust tools with `cargo install --locked cargo-deny cargo-nextest cargo-shear@1.11.0`.
Keep this worktree's own `target/` and reuse it across runs. Remove the worktree after merge
or abandonment. For direct Cargo commands use
`CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0` and, if available, `RUSTC_WRAPPER=sccache`.
See [local checks](../../../docs/testing.md#local-checks) for selection and reuse.
When changing layers or desktop commands, run `cargo xtask gen` and commit its output.

## Open the pull request

Open it ready for review at the first push; an upper PR of a stack stays Draft until the stack is
registered (see [Dependent pull requests](#dependent-pull-requests)). Title: what changes, in the imperative. Description:

- **What and why** — the user-visible or architectural effect and the reason.
- **Verification** — commands run and their result; what could not be verified and why.
- **Left for later** — follow-ups with an issue or the pull request that will do them.
- **设计对照** — when the change alters what the UI shows: follow the `match-design` skill and list,
  for each page it touches, the design's render, the local screens you compared with it and every
  remaining difference with its reason. It needs no pictures; do not wait for CI to write it.

Write it for a reviewer who reads it once: the current result in a few lines per section. Leave out
run logs, tallies of earlier runs, commit or tree hashes (except an upper PR's base SHA, below), review and CI run IDs and the history of
fixes; commits, review threads and CI already hold them. Link a CI run or comment when a detail
matters.

## Dependent pull requests

Use a [native GitHub stack](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/creating-stacked-pull-requests)
when two or more small pull requests must land in order. Open the bottom PR against `main` and each
upper PR against the branch below it. Select **Create stack** on GitHub, or use `gh stack init`,
`gh stack add`, and `gh stack submit` with the official `github/gh-stack` extension; when `gh stack`
is missing, install it first (`gh extension install github/gh-stack`). When you create an upper
branch, record the lower commit it starts from (`git rev-parse <lower branch>`) as its base SHA in
the upper PR's description, the one hash the description keeps, and update it whenever you restack.

Keep each upper PR Draft until GitHub shows the stack in the expected order and the PR's diff holds
only its own layer; only then mark it Ready. `gh stack submit`'s editor creates new PRs ready for
review by default: switch each upper PR to draft with its **CREATE AS** toggle, or run
`gh stack submit --auto`, which creates drafts unless given `--open`, and then rewrite the generated
titles and descriptions. If the stack cannot be registered (the tool or API
refuses), leave the upper PR Draft and report that it needs linking on GitHub. If the lower PR is
merged first anyway, replay the upper PR's own commits onto the latest `main` (below) before
marking it Ready.

Never point a PR at another PR's branch without registering the stack. Squash merging the lower PR
puts its changes on `main` as a new commit while the upper branch keeps the original commits, so
the upper PR then carries the lower changes twice and conflicts wherever the two sides overlap.

For a cross-layer API change, put the contract in the lowest relevant PR and stack its consumers
above it. Exercise the affected contracts and behaviours on the integrated code, including IPC
replay, shutdown or query refresh when relevant.

Keep native stack branches linear. Coordinate rebases with anyone working on those branches.
Use GitHub's **Rebase stack** or `gh stack rebase` when a lower layer or `main` changes. After
resolving conflicts, compare the upper PR's diff to its lower layer and rerun the affected checks.
For a long or conflicted restack, use `git range-diff` to review the before and after patch series.

To replay an upper branch after its lower PR was squash merged, start from the recorded base SHA,
not from `git merge-base` with the lower branch, which can return an older ancestor once the lower
branch was amended or rebased. Confirm the base SHA is still an ancestor
(`git merge-base --is-ancestor <base SHA> <upper branch>`) and that
`git log --oneline <base SHA>..<upper branch>` lists only the upper layer's commits. When none was
recorded, use the newest commit of the upper branch that is also in the lower PR's own commit list
(`gh pr view <lower PR> --json commits`; GitHub keeps it after a squash merge) and check it the
same way. Then run
`git rebase --onto origin/main <base SHA> <upper branch>`, rerun the checks and push. When the
published history must be kept, replay those commits on a temporary branch instead
(`git switch -c replay origin/main && git cherry-pick <base SHA>..<upper branch>`), merge the same
`origin/main` into the upper branch, and require `git diff replay <upper branch>` to be empty: comparing whole
trees catches lower-PR fixes the merge undid in files that merged cleanly, where comparing the two
patches would also flag harmless context changes on `main`. Then rerun the checks and push. Either way only the
Git history moved: if the PR still targets the old lower branch on GitHub, change its base to `main`
(`gh pr edit <PR> --base main`), confirm **Files changed** holds only this layer, and wait for the
new checks before marking it Ready.

## While it is open

- For a failed `CI` run, inspect the failed logs and confirm the run still covers the current head.
  Fix regressions and push the fix. For a transient failure, prefer `gh run rerun <run-id> --failed`
  (**Re-run failed jobs**). [GitHub reruns dependent jobs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
  including `CI ok` and keeps outputs from successful jobs. Check the new attempt. If it fails again,
  investigate before retrying. Rerun all jobs only when successful checks also need to run again.
- When a review round finishes, collect all unresolved comments, including low and optional findings.
  Fix each valid finding and explain any that do not apply on their threads. Separate local commits
  are fine. Check the combined changes once and recheck the threads before pushing. Include new
  findings and validate any further changes, then push once for the round if there are changes.
  Check again after the round, even if it only needed replies. Carry any comments still to be
  handled into the next round, including comments on earlier commits.
- Keep the description current when scope changes: rewrite it to the current state instead of
  appending to it.
- Conflicts in `Cargo.lock` or `pnpm-lock.yaml`: take the base's version, then let the tool
  re-resolve (`cargo check`, `pnpm install`). Conflicts in generated files: take either side and
  run the generator again. Never merge generated text by hand.
- For standalone PRs, resolve merge conflicts by merging the base into the pull request branch
  and preserve published history. The merge hook checks size limits, and `pnpm check:size`
  checks the combined changes before you commit. For native stacks, follow the rebase workflow
  above and run `pnpm check:size` before pushing because rebases do not run the merge hook.
- If a PR adds a store migration, update it to the latest base and wait for `CI ok` before merging
  so the ordering check includes migrations that reached the base in the meantime.

## Merge

Each PR being merged needs one approval and a passing `CI ok`. Squash merge from the bottom of a
native stack through GitHub's stack merge controls or its asynchronous merge API. After a partial
merge, verify GitHub has updated the remaining stack and check the new PR diffs and CI status.

# Retrieval evaluation

Tasks that measure how well an agent can find answers in Catch's history through the CLI. Each task asks a question someone could put to their agent and names
the records that answer it. `apps/cli/tests/retrieval_eval/` builds a snapshot from the task
set's agent home with the real `catch` binary, checks every annotation against that snapshot, runs
each query through `catch search` and through other candidate searches, and compares the ranks with
the committed results.

The retrieval layer and [agent preflight](#agent-runs) run offline. Model trials require an explicit paid invocation.

## Reproduce the synthetic pilot

The [17 tasks](pilot.json) use the [design sample](../engine-preview/design/README.md).
The CLI test checks [search results](pilot-results.json) and [candidate rankings](pilot-candidates.md).
The [Markdown comparison](pilot-markdown.md) and [scale measurements](desktop-scale.md)
document separate experiments. No dataset login or personal history is needed.

```sh
cargo test -p catch-cli --test retrieval_eval
node --test scripts/retrieval-eval/*.test.ts
node scripts/retrieval-eval/markdown-compare.ts
node scripts/retrieval-eval/recovery.ts pilot
```

Use Node 24, Cargo and ripgrep. If search changes intentionally, rerun the Rust test with
`UPDATE_RETRIEVAL_EVAL=1` and review the pilot results diff.

## Publication boundary

Publish only the synthetic pilot, the method and [aggregate results](summary.md).
Keep real session manifests, project mappings, transcripts, questions, annotations, per-query
scores, trial logs and evidence tables local. This directory ignores all other paths.
Run `bash .github/scripts/check-retrieval-fixtures.sh` after staging to check the index.
Review the contents of allowed files too. Never paste real examples into pilot inputs.

## A task set

```json
{
  "home": [{ "from": "../engine-preview/design/home/.claude", "to": ".claude", "replace": { "/Users/me": "{home}" } }],
  "tasks": [{
    "id": "pilot-01",
    "split": "dev",
    "kind": "exact",
    "language": "zh",
    "question": "The question as a person would ask their agent",
    "queries": ["what someone would type into catch search"],
    "evidence": [[{ "agent": "codex", "session": "…", "in": "prompt", "quote": "…" }]],
    "answer": "The facts a correct answer states"
  }]
}
```

- `home` copies files and directories into a new home, `from` relative to the task file.
  `replace` rewrites text in the copied files; `{home}` stands for the new home.
- `corpus` (optional) names a list of downloaded sessions, relative to the task file, for a home
  the repository does not hold. The test fails unless Catch read exactly as many session files of
  each agent as the list names (a sub-agent's file joins its parent's conversation).
- `split`: `dev` tasks may guide changes to the CLI or a skill; `holdout` tasks only confirm a
  change whose acceptance threshold was written down before they were run.
- `kind`: `exact` (find a conversation from words it contains), `fuzzy` (from a loose memory, other
  words or another language), `decision` (why something was decided, or what it was finally decided),
  `cross_session` (several conversations together), `artifact` (a file an agent wrote), `cut`
  (the answer was in content the archive does not keep) and `no_answer` (nothing in history
  answers it).
- `language`: the language of the question and its queries, `zh`, `en` or `mixed`.
- `queries`: one to three searches a person would write without knowing the record's exact words.
  Each query is measured on its own.
- `evidence`: the facts the answer needs, one group per fact. A group lists alternative records
  that each support the fact. `no_answer` tasks have none.
- `in`: where the quoted text is.
  - `prompt` and `reply`: a message of the user or the agent in the conversation's main thread.
  - `title`: the title the source recorded.
  - `tool_output`: what a tool returned, which the archive does not keep
    (`docs/transcript-archive-contract.md`). The quote must be in a tool's result in the agent's
    own files and in nothing the archive keeps of the conversation, such as a command's arguments
    or a written file's path; annotate those where they are, or leave them out.
  - `file`: a file the conversation wrote; give its `path` from the home.
- `quote`: a piece of the record's text, exactly as it is there.

## What the results count

- **Unit**: a conversation. `catch search` lists conversations, best match first, with its default
  limit; a candidate that lists messages keeps each conversation where it first appears, so a
  conversation's rank is the rank an agent sees it at.
- **Recall@10**: for each query, the share of evidence groups with a kept record in a conversation
  among the first 10. **MRR@10**: one over the rank of the first such conversation, 0 when none is
  among the first 10. Both are averaged over the queries of answerable tasks; `no_answer` queries
  only count how many returned any conversation, and how many returned one that the search does
  not mark as matching only some words of the query.
- **Attribution** of each evidence group, in this order:
  1. `not_retained`: no alternative is kept by the archive (`tool_output` only).
  2. `found`: a kept alternative's conversation is among the first 10.
  3. `excluded`: every kept alternative is in an archived conversation or a hidden project, which
     search leaves out. Otherwise only the alternatives search can list decide between the next two.
  4. `not_indexed`: none of them is in what the search reads (`catch search` reads the user's
     prompts and the agent's replies in the main thread).
  5. `not_found`: one is, and the query did not bring it into the first 10.

## Candidates

A candidate is a search `catch search` could be, measured on the same snapshot (ADR-0001 §9).
`crates/store/src/search_candidates.rs` builds them behind catch-store's `retrieval-candidates`
feature, which only tests enable; the list compared is in `apps/cli/tests/retrieval_eval/candidates.rs`.
`current` changes nothing, and the test fails unless it lists exactly what `catch search` lists, with
the same marks, so every candidate is measured against the shipped one. Each other candidate undoes
one thing `catch search` does:

- `prompts_only`: only the user's prompts are searched, not the agent's main-thread replies; a miss
  whose answer is in a reply is then `not_indexed` rather than `not_found`.
- `every_term`: a message must hold every term of the query, not any.
- `newest_first`: matches are ordered newest first rather than by FTS5's bm25.
- `per_message`: a row per matching message rather than per conversation, so fewer conversations fit
  in the CLI's default limit.
- `previous` undoes all four: it is the search that `catch search` replaced, which listed the
  user's prompts holding every term, newest first.

Matching any term lists conversations for `no_answer` queries too, so `catch search` marks each
conversation none of whose messages holds every word, and the report counts the `no_answer` queries
that list a conversation without that mark. The pilot cannot measure ranking or the limit: few of
its conversations match any query. Decide on the real task sets below, against the
[acceptance threshold](#acceptance-threshold).

## Historical Markdown reading directory

Run `node scripts/retrieval-eval/markdown-compare.ts` with ripgrep on PATH. It builds the CLI, syncs
the pilot fixtures into the evaluation snapshot and prints a fresh directory under `target/markdown-eval/`.
Open its `library/README.md` in an editor. Each linked file contains one visible conversation’s
numbered, masked main-thread messages from `catch messages --json`. The directory works offline.
The output is a static reading copy. Only the isolated fixture snapshot participates in the sync.

The run compares all predefined queries with the shipped CLI and with case-insensitive fixed-string
ripgrep across the conversation files, including their headings. Each whitespace-delimited term is an
alternative. More occurrences rank first, with ties broken by filename. The contents page is excluded.
`results.json` keeps both top tens, gold conversation ranks and process-inclusive elapsed times per
query. Scoring follows the conversation-level metrics above, including cut queries and the separate
no-answer count. The CLI score must reproduce the committed pilot baseline.

For an offline check using the current desktop publisher, run
`node scripts/retrieval-eval/agent-run.ts pilot --tasks pilot-02,pilot-03,pilot-07,pilot-14 --groups B,D --repeat 1`.
See [the first comparison](pilot-markdown.md) for results and limits.

## Real task sets

The historical experiments used [SWE-chat](https://huggingface.co/datasets/SALT-NLP/SWE-chat)
from SALT-NLP under [ODC-BY 1.0](https://opendatacommons.org/licenses/by/1-0/).
Separate contributor groups supplied the development and holdout sets. A third independent
sample measured paired task completion and archive recovery. See the [summary](summary.md)
for the dataset revision, sample sizes and limitations.

### Optional local inputs

Exact replay requires separately authorized inputs. The downloader cannot recreate the
sample selection, annotations or expected results. Follow the dataset terms and honor
withdrawals. Keep credentials out of commands, logs and uploads.

- Search and tracing use local `swe-chat` and `swe-chat-holdout` task sets, their
  `<set>-corpus.json` manifests, and `swe-chat-trace.json` for the development set.
  With the manifests present and `HF_TOKEN` available to the download process,
  `node scripts/retrieval-eval/swe-chat.ts` prepares isolated homes under
  `target/retrieval-eval/`. With local baselines present, run
  `cargo nextest run -p catch-cli --test retrieval_eval --run-ignored all`.
- The independent run requires local `quality60/` files for the corpus, projects,
  tasks, protocol and frozen checksums. Run `node scripts/retrieval-eval/swe-chat.ts quality60`
  to prepare the authorized sample, then `node scripts/retrieval-eval/recovery.ts quality60`
  for offline recovery. The public pilot exercises the same archive round trip.
- Supply the token only to the download process. Keep downloaded sessions and generated
  snapshots under the ignored `target/` directory.

### Writing and checking tasks

- Pick each task from a conversation read in context, not from one matching line: the answer states
  only what the conversation says.
- Check every task again in a separate pass after writing a batch: read the conversation around each
  quote, make sure the evidence answers the question and nothing later in the history changes the
  answer, and search a `no_answer` question's terms and their synonyms in both languages. The test
  checks that each quote is where it says; this pass checks that it means what the task says.

## Acceptance threshold

Set from the [SWE-chat development aggregates](summary.md) before any holdout task was written.
A change to `catch search` is accepted when, on the holdout set, it meets every line below against
the search it replaces (`current` in the results before the change), on the same snapshot. Scores
are the report's: means over the answerable queries, rounded to three places.

| Line | Holds when | Dev: `combined` against `current` |
|---|---|---|
| Recall | Recall@10 is at least `current`'s plus 0.30, or at least 0.80 and not below `current`'s | 0.842 against 0.220 |
| Ranking | MRR@10 is at least `current`'s plus 0.25, or at least 0.65 and not below `current`'s | 0.709 against 0.188 |
| Each language | Recall@10 in each of the `en` and `zh` slices is at least `current`'s plus 0.20, or at least 0.75 and not below `current`'s | `en` 0.813 against 0.327, `zh` 0.852 against 0.074 |
| Nothing lost | At most 2 answerable queries find fewer evidence groups in the first 10 than `current` | none of 73 |
| No answer | At most one more `no_answer` query than with `current` lists a conversation that the output does not mark as matching only part of the query | 10 of 12 against none: fails |

- Resampling the 73 dev queries' gains, a set of 40 queries gains less than 0.44 Recall@10 in fewer
  than 1 draw in 100, and less than 0.36 MRR@10 as rarely. The lines sit lower, as the holdout
  users' history may be harder to search, yet more than three standard errors above no gain (about
  0.075 for 40 queries), so chance alone rarely passes them. The absolute values keep a line
  reachable if `current` already does well on the holdout, without letting a change score below it.
- The language line keeps one language from carrying the other; on dev, Chinese gained more, from
  far lower.
- "Nothing lost" keeps what `catch search` already finds, mostly `exact` queries; two allow a
  conversation at the edge of the first 10 to be pushed out.
- An agent given conversations for a question nothing answers has to know they only partly match.
  `combined` lists every match alike, so it fails this line as measured; `replies`, which still
  needs every term, lists nothing for all 12.

The holdout set holds 30 to 40 tasks from SWE-chat users the dev set does not use: at least one
writing English and one Chinese, with Claude Code and Codex sessions. It has at least 20 answerable
queries in each of `en` and `zh`, at least 5 `no_answer` tasks and every other kind but `artifact`.
Its tasks are written and checked as dev tasks are.

- Design changes from the dev set. Read holdout tasks and their results only to check the tasks
  and to judge a change against this table.
- The holdout set first runs over the candidates, which shows whose retrieval holds on other
  people's history (the first four lines; the fifth depends on how results are shown). A change to
  `catch search` runs it again when final, and its pull request reports every line, passing or not.
- Never change this table or a holdout task to make a change pass. A task found wrong after a run
  is fixed in a pull request of its own that names the results it moved.

## Tracing lines

`swe-chat-trace.json` asks who wrote some lines of a file and why, as someone who selects them in an
editor would. It compares two ways an agent can start answering:
`catch file <path>`, which lists the conversations that wrote the file, newest first, and
`catch file <path> --lines <first>-<last>`, which lists those whose writes added the selected lines,
most lines first.

```json
{
  "home": [{ "from": "../../target/retrieval-eval/swe-chat/home/.claude", "to": ".claude", "replace": { "/Users/me": "{home}" } }],
  "corpus": "swe-chat-corpus.json",
  "tasks": [{
    "id": "trace-01",
    "question": "Who wrote these lines, and why",
    "file": "the file, from the home",
    "first": 2598,
    "lines": ["the selected lines, as the file has them now"],
    "writers": [{ "agent": "claude-code", "session": "…", "lines": [[2598, 2616]], "in": "prompt", "quote": "…" }],
    "unwritten": [[2627, 2629]],
    "ambiguous": [[2568, 2568]],
    "answer": "Which conversations wrote them, and why, in their own words"
  }]
}
```

- `writers`: each conversation whose recorded writes left some selected lines as they are now,
  with those lines, and a quote from its prompts or replies that says what they are for, checked as
  a search task's evidence is.
- `unwritten`: lines no recorded write left as they are: they were in the file before its first
  recorded write, or changed between two recorded writes.
- `ambiguous`: lines whose writer depends on how a diff pairs lines that repeat, such as `}` or
  `</div>`. They are not scored.
- Each selected line that is not blank is in exactly one of these. Blank lines count for nothing,
  as in `--lines`.

The writers come from replaying every recorded write of the file in order, from the hunks
`catch file --diff` reads, against the whole file each Claude Code write records before it
(`originalFile`); a difference from that file is a change between recorded writes. A line keeps its
writer when a later change re-adds it with only its whitespace changed, as `git blame -w` credits
it. The replay pairs repeated lines two ways, in order within each hunk and by a whitespace-blind
diff of each hunk's two sides; the lines where they disagree are `ambiguous`. Tasks come from files
that two or more conversations wrote and whose every recorded write applies to the replay: 108 of
the 228 such files in the dev sessions. The test checks that each line credited to a writer is
among the lines its recorded changes added, ignoring whitespace.

The download holds sessions, not projects, so the test writes the selected lines at their numbers,
after blank lines, which match nothing; `--lines` reads only the selected lines. It then counts, for
each interface, as for search: Recall@10 and MRR@10 over a task's writers, the conversations
`listed`, and the `others` among the first 10, which wrote none of the selected lines. For each
scored line, it counts what `--lines` named:

- `attributed`: its writer alone.
- `shared`: its writer and other conversations, which added the same text elsewhere or re-added it
  with other whitespace.
- `misattributed`: other conversations only. `missed`: none.
- `unwritten_unmatched` and `unwritten_claimed`: an unwritten line that no conversation or some
  conversation claims.

The experiment kept the development sessions on disk, so `--lines` matches what the session files hold; matching an
archive's fingerprints (ADR-0016) is not measured here.

## Agent runs

Use Node 24, Cargo and ripgrep on macOS. Run from the repository root.

```sh
node --test scripts/retrieval-eval/*.test.ts
node scripts/retrieval-eval/agent-run.ts pilot --preflight
```

The runner defaults to offline preparation. It builds Catch, syncs an isolated copy of the fixture
home, moves the sources offline, prepares each selected client and group once, exercises the CLI
on trial copies and saves a plan under `target/agent-eval/<set>/offline-*/`. It launches neither
agent. It does not verify account access, client sandbox enforcement, discovery or answer quality.
The other sets require [authorized local inputs](#optional-local-inputs).

| Group | What the agent receives |
| --- | --- |
| A | Copies of index.db and archive.db, schema and read-only instructions. A diagnostic control that can see unmasked data. |
| B | The CLI and a request to consult its help. |
| C1 | The CLI and an explicit request to read the [frozen CLI Skill](../../scripts/retrieval-eval/cli-skill.md) in the working directory. |
| C2 | The B prompt unchanged, with the same Skill installed in the isolated client's configuration directory. |
| D | Ordinary file tools and the visible subset of the desktop Markdown library. |

Each task rotates the starting group across repeats. `--tasks` and `--groups` accept comma-separated
lists. Defaults are all tasks and groups, `--repeat 3`, `--jobs 1`, `--seconds 300` per process.
Use the same set, task selection, timeout and concurrency for both clients. Freeze the version,
model, budget, questions and acceptance criteria before scoring a holdout. Compare groups within
a client on the same snapshot. Separate earlier experiments and newly held-out questions.

**Paid trials are manual.** Only adding `--run-paid` and selecting one of `--agent claude` or
`--agent codex` sends questions and retrieved history to that provider. Check the offline plan
first. Claude Code defaults to claude-sonnet-5-5 and `--budget 1` USD per attempt. It needs an
isolated login via CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY. Codex defaults to gpt-6.2-sol
at low effort and needs CODEX_API_KEY in the launcher environment. Codex reports token usage
including cached input once and has no dollar cap. Missing cost, turn counts and permission denials are shown as unavailable.
Codex turns count completed turns. Its event stream does not measure permission denials.
`--model` overrides one client's model. Each attempt has its own home, working directory, read-only
inputs and event stream. The Codex sandbox check runs before inference. Claude requires its sandbox.
Stop on a failed process or missing usage. After all workers exit, repeat the same paid invocation
with `--resume run-XXXXXX` to skip completed scores. Retries incur additional charges. Changed
inputs, scripts or versions prevent merging results. Never publish raw inputs, logs or answers.

### Desktop library and scale

The D arm calls the engine's test-only `markdown_library::retrieval::publish_snapshot` on a fresh
CLI store after completing first run in that isolated profile. It calls the production publisher.
No desktop UI, additional index page, session IDs or markup are added to the generated files.
`published.json` records the full manifest and `scope.json` separates the visible files from
hidden projects and archived conversations, retaining both flags. Only the aligned tree is copied
into the trial. The engine test `reading_scope_includes_hidden_and_archived_but_removes_excluded_files`
also checks removal on exclusion and the CLI search results for that exact snapshot.

D cites paths relative to the library and one-based line numbers. The evaluator resolves them only
through the private map. Unknown paths and out-of-range lines are invalid. A different line from
the same conversation still counts for conversation coverage. Each credited group without a matching
line needs support review. File access attribution checks literal arguments, including escaped spaces
and paths following a literal cd in one shell command. Dynamic paths and conditional execution
need trace review.
`evidence.json` locates case-insensitive literal quotes in those files. This checks availability
before inference. The independent quality60 set requires a match for each group. Other sets include
tool outputs or file evidence that may be absent from conversation text.

```sh
node scripts/retrieval-eval/agent-run.ts pilot --preflight --scale 150
node scripts/retrieval-eval/markdown-compare.ts --desktop offline-XXXXXX
```

Replace the last argument with the directory name printed by that preflight. Repeat with
`--scale 1000` and `--scale 10000`. With no scale the pilot has 15 conversations. Each larger set
adds a prefix of the same synthetic one-message conversations through normal CLI sync, grouped
in projects of 25, cycling through twelve common topics. The target counts visible conversations.
Larger existing sets cannot be shrunk. For the 60 independent tasks use a prepared quality60 cache
and `agent-run.ts quality60 --preflight --scale 150`. The fixed 33-query comparison is pilot only.
See [the offline measurements](desktop-scale.md) for scope and limitations.

### Scoring protocol

1. Grade `blind.json` using the answer, found flag and cited agent/session pairs before opening
   the key, usage or tools. Mark completeness, any unsupported
   claim and the reason. Check whether the answer distinguishes proposals from confirmed decisions,
   respects later corrections and acknowledges missing material. A person verifies support from the
   cited records and tool outputs, including equivalent sources. Record disagreement and adjudication.
2. Join via `review-key.json` to `runs.json` and the events. Backed counts citation coverage of all
   required groups using both agent and session identity, or abstention for no-answer tasks.
   Cut tasks are separate. A valid citation alone does not establish correctness. Check boundary
   flags, read attempts, actual access, denied operations and unparsed commands before counting
   successes. Report excluded or failed attempts and retries separately.
3. Distinguish a Skill tool invocation or observed instruction text from an attempted access.
   Unobserved means no such event. A client can load instructions without a visible tool event.
   Shell attribution uses static syntax and known reader options. It never executes the trace.
   CLI counts and errors use the same sample. Each shell tool must have a single simple
   foreground command with no negation, command or process substitution, or file redirection.
   Verify provisional calls, Skill access and boundary flags against the original events
   before drawing conclusions.
   Check dynamic filenames, unsupported utilities, conditional branches and mixed output in the
   events before inferring discovery or compliance. Classify missing evidence by retention,
   visibility, sync, indexing, ranking, retrieval, reading and interpretation.
4. Use `report.md` for individual answers and `summary.md` for group, language and task slices.
   Report paired differences and uncertainty by task, all-three success, unsupported claims,
   boundary violations, tool errors, input/output tokens, returned characters, elapsed time and
   available costs per verified success. Include failed-attempt spend separately. The automatic
   report measures backed runs only. Use C1 versus B for instruction quality, C2 versus B for
   installed benefit and C2 versus C1 for discovery. Keep the historical
   [Markdown comparison](summary.md) and scores separate.

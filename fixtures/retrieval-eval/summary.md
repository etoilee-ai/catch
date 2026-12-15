# Retrieval and recovery on SWE-chat

These historical results describe selected sessions from [SALT-NLP, SWE-chat](https://huggingface.co/datasets/SALT-NLP/SWE-chat)
at revision `202b071f18e03c79df5a7287565ce2ebc5ee7756` under [ODC-BY 1.0](https://opendatacommons.org/licenses/by/1-0/).
The [synthetic pilot](README.md#reproduce-the-synthetic-pilot) exercises the evaluation locally.
Reproducing the historical scores requires separately authorized data and annotations.

## Search and file attribution

The development and holdout samples contained 281 and 157 source sessions from separate
contributors. Each had 73 scored queries and 12 no-answer queries. Search results were
deduplicated by conversation. Recall measures the share of required evidence groups
represented in the first ten results. MRR measures the reciprocal rank of the first
relevant conversation, with zero for a miss. Both scores average across scored queries.

| Search variant | Dev Recall@10 | Dev MRR@10 | Holdout Recall@10 | Holdout MRR@10 |
| --- | ---: | ---: | ---: | ---: |
| Prompts and replies, ranked by BM25 | 0.842 | 0.709 | 0.740 | 0.644 |
| Prompts only | 0.695 | 0.584 | 0.664 | 0.526 |
| Require every term | 0.444 | 0.455 | 0.308 | 0.329 |
| Newest first | 0.226 | 0.083 | 0.212 | 0.091 |
| One result per message | 0.818 | 0.709 | 0.733 | 0.644 |
| Prompts only, all terms, newest first, per message | 0.220 | 0.188 | 0.110 | 0.123 |

The first variant returned results on 10 of 12 development and all 12 holdout no-answer
queries. Every such result was marked as a partial term match.

Across 23 file attribution tasks, restricting the lookup to selected lines increased
Recall@10 from 0.957 to 1.000 and MRR@10 from 0.474 to 1.000. Of 657 nonblank lines,
490 had a unique correct attribution, 127 matched the writer and others, 17 had no
recorded write and remained unmatched, and 23 were ambiguous and excluded. All source
sessions were available. The [method](README.md#tracing-lines) does not measure recovery
after source deletion.

## Paired answer quality

For each question, separate Codex CLI processes used either Catch CLI or file tools on
a static Markdown export of visible, masked main-thread messages. Each pair used the same
snapshot and citation requirements. One reviewer graded each answer against predefined facts
and evidence with the interface and usage hidden. A citation alone did not earn credit.
The experimental export differs from the desktop library.

- On 42 development questions, the CLI cited all required evidence groups on 33 of 33
  answerable questions and Markdown on 32 of 33. Total tokens were 3,305,262 and 2,957,835.
- On 36 holdout questions, the CLI produced 34 complete answers and Markdown 36. Two
  CLI trials accessed a database outside the assigned interface. Excluding those pairs,
  Markdown used 15.1% fewer tokens. Both interfaces completed all 12 separate diagnostic
  questions, where Markdown used 20.6% fewer tokens.
- In an exploratory ten-task Claude Code comparison, all three interfaces (database,
  CLI and CLI with Skill) cited all required groups on eight answerable tasks. One
  Skill run crossed its assigned boundary. A second comparison after message lookup
  was available recorded 8/8 for CLI and 7/8 with Skill. These are citation counts.

The independent sample excluded earlier contributors, repositories and sessions. The
experiment used 151 source files and froze 60 questions and 131 facts before inference.
Each interface ran once per question with network tools disabled and low reasoning effort.

| Question group | Both complete | CLI only | Markdown only | Neither |
| --- | ---: | ---: | ---: | ---: |
| Lookup and decisions | 33 | 1 | 0 | 0 |
| Diagnostic | 26 | 0 | 0 | 0 |
| Total | 59 | 1 | 0 | 0 |

Both interfaces retrieved support for all 131 facts. One answer treated an earlier
configuration as current. CLI used 3,884,728 tokens and Markdown 3,455,194, counting
cached input once. Mean elapsed times were 26.42 and 25.43 seconds respectively.
The small, curated sample and single trials cannot establish equivalence or predict
cost and latency for other histories.

## Offline recovery

After removing the source home and index, archive replay restored 150 sessions,
4,270 messages, 7,948 tool calls and 1,564 file writes. The reading export retained
all 4,263 visible main-thread messages across 149 conversations. It did not preserve
structured tool calls, write events or the seven side-thread messages.

A separate round trip stored full record blocks and metadata alongside readable text.
With settings and profile state retained, rebuilding the archive and replaying it
reproduced the compared tables. The prototype occupied 48,266,678 bytes versus
11,898,880 for the archive. This experiment tested format fidelity only.

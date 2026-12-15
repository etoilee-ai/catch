# Candidate searches: pilot

Generated from `pilot.json` by `apps/cli/tests/retrieval_eval/` (README.md); regenerate it
rather than edit it. `current` is what `catch search` does; every other candidate undoes one
thing in it, except `previous`, the search it replaced, which undoes them all. Scores are means
over the queries of answerable tasks, with the rows the CLI lists by default (20). A
no-answer query counts in the last column when a conversation listed is not marked as matching
only some words of the query: one of its messages holds every word.

| Candidate | Change | Recall@10 | MRR@10 | No-answer queries listing any | Listing one not marked |
|---|---|---:|---:|---:|---:|
| current | none: prompts and replies holding any term, by bm25, a row per conversation | 0.862 | 0.805 | 1 of 4 | 1 of 4 |
| prompts_only | the user's prompts only | 0.690 | 0.632 | 1 of 4 | 1 of 4 |
| every_term | messages holding every term, not any | 0.690 | 0.672 | 1 of 4 | 1 of 4 |
| newest_first | ordered newest first, not by bm25 | 0.862 | 0.810 | 1 of 4 | 1 of 4 |
| per_message | a row per matching message | 0.862 | 0.805 | 1 of 4 | 1 of 4 |
| previous | all of the above: the search this one replaced | 0.483 | 0.483 | 1 of 4 | 1 of 4 |

## Recall@10 by slice

| Slice (queries) | current | prompts_only | every_term | newest_first | per_message | previous |
|---|---:|---:|---:|---:|---:|---:|
| all (29) | 0.862 | 0.690 | 0.690 | 0.862 | 0.862 | 0.483 |
| split:dev (29) | 0.862 | 0.690 | 0.690 | 0.862 | 0.862 | 0.483 |
| kind:artifact (3) | 1.000 | 0.667 | 1.000 | 1.000 | 1.000 | 0.667 |
| kind:cross_session (2) | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| kind:cut (2) | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| kind:decision (9) | 1.000 | 0.889 | 0.667 | 1.000 | 1.000 | 0.333 |
| kind:exact (5) | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| kind:fuzzy (8) | 0.750 | 0.375 | 0.500 | 0.750 | 0.750 | 0.250 |
| language:en (4) | 0.500 | 0.000 | 0.250 | 0.500 | 0.500 | 0.000 |
| language:mixed (19) | 0.895 | 0.789 | 0.737 | 0.895 | 0.895 | 0.526 |
| language:zh (6) | 1.000 | 0.833 | 0.833 | 1.000 | 1.000 | 0.667 |

## MRR@10 by slice

| Slice (queries) | current | prompts_only | every_term | newest_first | per_message | previous |
|---|---:|---:|---:|---:|---:|---:|
| all (29) | 0.805 | 0.632 | 0.672 | 0.810 | 0.805 | 0.483 |
| split:dev (29) | 0.805 | 0.632 | 0.672 | 0.810 | 0.805 | 0.483 |
| kind:artifact (3) | 1.000 | 0.667 | 1.000 | 1.000 | 1.000 | 0.667 |
| kind:cross_session (2) | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| kind:cut (2) | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| kind:decision (9) | 0.889 | 0.778 | 0.611 | 0.944 | 0.889 | 0.333 |
| kind:exact (5) | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 |
| kind:fuzzy (8) | 0.667 | 0.292 | 0.500 | 0.625 | 0.667 | 0.250 |
| language:en (4) | 0.500 | 0.000 | 0.250 | 0.500 | 0.500 | 0.000 |
| language:mixed (19) | 0.842 | 0.737 | 0.711 | 0.868 | 0.842 | 0.526 |
| language:zh (6) | 0.889 | 0.722 | 0.833 | 0.833 | 0.889 | 0.667 |

## Evidence groups by outcome

| Outcome | current | prompts_only | every_term | newest_first | per_message | previous |
|---|---:|---:|---:|---:|---:|---:|
| not_retained | 2 | 2 | 2 | 2 | 2 | 2 |
| found | 27 | 22 | 22 | 27 | 27 | 16 |
| excluded | 0 | 0 | 0 | 0 | 0 | 0 |
| not_indexed | 0 | 1 | 0 | 0 | 0 | 6 |
| not_found | 2 | 6 | 7 | 2 | 2 | 7 |

## Queries a candidate changes

A cell gives each evidence group's rank or why it was missed, or for a no-answer query how
many conversations were listed; `=` is the same as `current`.

| Task | Query | current | prompts_only | every_term | newest_first | per_message | previous |
|---|---|---|---|---|---|---|---|
| pilot-03 | 502 原因 | 1 | = | not_found | 2 | = | not_indexed |
| pilot-03 | upstream 端口 | 1 | not_indexed | not_found | = | = | not_indexed |
| pilot-04 | 截图 改名 | 3 | = | not_found | 2 | = | not_found |
| pilot-04 | 截图 重命名 | 1 | = | = | 2 | = | = |
| pilot-05 | screenshot rename | 1 | not_found | not_found | = | = | not_found |
| pilot-05 | rename-shots | 1 | not_found | = | = | = | not_found |
| pilot-06 | Windows 打包 失败 | 2 | = | not_found | 1 | = | not_indexed |
| pilot-06 | 打包 原因 | 2 | = | = | 1 | = | not_indexed |
| pilot-07 | Windows 打包 | 2, 1 | = | = | 1, 2 | = | 1, 2 |
| pilot-08 | competitors.md | 1 | not_found | = | = | = | not_found |
| pilot-10 | PRD 数据源 | 1 | = | = | = | = | not_indexed |
| pilot-11 | save_note 并发 | 1 | = | = | = | = | not_indexed |
| pilot-13 | 时区 | 1 | not_found | = | = | = | not_found |

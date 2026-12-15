# Desktop Markdown retrieval at three sizes

2026-12-15, macOS, Node 24.22.3. [Reproduction](README.md#desktop-library-and-scale).
Both clients' isolated inputs passed preparation in all five groups. No agent or model was run.
The independent quality60 snapshot, expanded to 150 visible conversations, had a literal source
line for all 131 annotated groups. That checks the availability of evidence only.

The following separate experiment uses the design pilot's 17 tasks and the same 33 queries at
each size. Each number is a single observation. The 29 scored queries include two for stripped
content. One of the four no-answer queries returned a hit with each method at every size.

| Visible conversations | CLI Recall@10 | Files Recall@10 | CLI MRR@10 | Files MRR@10 | CLI mean ms | Files mean ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 150 | 0.828 | 0.828 | 0.793 | 0.759 | 59.6 | 6.8 |
| 1,000 | 0.828 | 0.828 | 0.793 | 0.744 | 27.3 | 11.7 |
| 10,000 | 0.828 | 0.759 | 0.793 | 0.724 | 20.5 | 67.8 |

The file search counts case-insensitive literal occurrences of any query term across the entire
generated file, with ties broken by path. At 10,000 conversations the two queries asking for
the cause of a 502 and an eight-hour time difference fell outside the first ten. Both placed
first in the CLI. Numeric terms also match sample numbers, timestamps and file markup.
The distractors are short and synthetic. The result characterizes this particular ranking rule.
Agents can refine their searches and choose other tools.

Times include launching the search process. The disk cache and overlapping local checks were
uncontrolled. These observations cannot establish a latency crossover or predict agent success,
token use or cost. For a new measurement use the same checkout for preparation and comparison,
save the local results separately and record the client, workload and repetitions.

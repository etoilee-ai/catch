# Markdown reading directory on the retrieval pilot

On 2026-12-11, both arms used the same isolated pilot snapshot.
The reading directory contained 15 conversation files and a contents page. All 17 development tasks
and their 33 predefined queries were included. The 29 scored queries include the two whose
evidence was removed. The other four queries ask questions the snapshot cannot answer.

| Measure | catch search | Markdown + ripgrep |
| --- | ---: | ---: |
| Mean evidence-group Recall@10 | 0.862 | 0.897 |
| MRR@10 | 0.805 | 0.793 |
| No-answer queries returning any conversation | 1/4 | 1/4 |

The entire recall increase came from one query. For `main window`, literal substring matching
picked up `MainWindow.tsx` in the relevant reply, placing it first. The CLI returned no relevant
conversation in its top ten. For `截图 重命名` and `时间 8 小时`, the CLI placed the annotated
conversation first and occurrence count placed it third. The CLI reproduced the committed pilot
scores. These are ranks of conversations; citing evidence and answering a question require reading it.

The Claude Code comparison attempted four pilot tasks in each arm. All eight requests
were denied before inference. These attempts produced no answers, model usage or tool
calls and are excluded from the quality and latency results.

The pilot is a small design fixture; only five conversations could fall outside a full top ten.

## Codex end-to-end comparison

On 2026-12-11, Codex CLI 0.174.0 ran `gpt-6.2-sol` at low reasoning effort in
eight fresh ephemeral sessions. Each question went to CLI (B) and Markdown (D)
once. Each pair ran concurrently. Both arms used the same four questions,
Chinese answer instructions, JSON citation format and retrieval scorer. The CLI arm
used a copy of the existing pilot store. The Markdown arm used the previously
generated 15 conversations. The fixture databases had identical SHA-256 hashes
before and after the experiment.

| Pilot task | Answer and evidence review | B tokens | D tokens | B seconds | D seconds |
| --- | --- | ---: | ---: | ---: | ---: |
| 02, locate the nginx chat | Both identified the annotated Codex session and its opening question. | 53,987 | 39,441 | 27.29 | 27.43 |
| 03, explain the 502 | Both identified the upstream at port 3000 and the backend listening on 3001. | 53,954 | 39,342 | 21.92 | 19.98 |
| 07, trace Windows packaging | Both cited both sessions, distinguished the failure report from the script change and described the suspected cache issue as uncertain. | 56,721 | 55,105 | 31.44 | 28.18 |
| 14, look for Kubernetes deployment | Both scoped the negative finding to the available history and returned no citations. | 54,166 | 55,690 | 21.80 | 23.69 |

The reviewer checked the final replies against the annotated conversations.
Both arms answered all four questions correctly, with all four required evidence
groups covered across the three answerable tasks and zero unknown citations.
Both answered the requested nginx cause directly. Neither included the optional
configuration-test and reload instructions in the reference answer. Markdown
answers could also point directly to a file. Links into an ephemeral trial
directory expire when it is removed, while the cited agent and session ID persist.

| Across four requests | CLI (B) | Markdown (D) |
| --- | ---: | ---: |
| Input tokens, including cache hits | 217,273 | 188,087 |
| Of which cached input | 195,072 | 168,192 |
| Output tokens | 1,555 | 1,491 |
| Total tokens | 218,828 | 189,578 |
| Mean wall time per request | 25.61 s | 24.82 s |
| Shell command executions | 20 | 11 |

Counts come from each Codex `turn.completed` event. Total tokens add input and
output once. Wall time spans client launch to exit and excludes copying the
fixture and checking isolation. The shell preflight verified that the assigned
material was readable and the repository task file was inaccessible. Inspection
of the 31 recorded commands found that both arms used their assigned interface.

The two nginx tasks account for 29,158 of the 29,250 tokens saved. On the
no-answer task Markdown used 1,524 more tokens and took 1.89 seconds longer.
Timing and cache usage are from one run per task in a 15-conversation development
fixture. The two nginx questions also refer to the same conversation.

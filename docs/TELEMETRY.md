# Telemetry catalog and contract

What Catch may send about its own use, under [ADR-0009](adr/0009-anonymous-diagnostics-and-usage-statistics.md),
implemented by `crates/telemetry`. A build sends nothing unless its release workflow compiled in a
destination (`CATCH_POSTHOG_TOKEN`, `CATCH_POSTHOG_HOST`).

## From the app to PostHog

The Rust uploader sends HTTPS requests directly to `https://us.i.posthog.com/batch/`
(ADR-0009 §5). Set `CATCH_POSTHOG_HOST` to the origin only. The uploader appends `/batch/`.
See the [release configuration](release.md#posthog) for the required project settings.

Usage and errors travel separately so that nothing sent joins `anon_id` to `install_id`: each
request holds one kind only, and each kind has its own upload timer, the second starting half an
interval after the first. Request times and retries move the timers afterwards; the separation of
the streams rests on the requests and identifiers, not on their timing. Each body is JSON of at most 64 KiB, without compression:

```json
{ "api_key": "phc_…",
  "batch": [ { "event": "conversation_opened", "distinct_id": "<anon_id>", "uuid": "…",
               "timestamp": "2026-11-24T14:00:00Z",
               "properties": { "from": "search", "agent": "codex",
                               "app_version": "0.4.0", "channel": "stable", "os": "macos",
                               "os_major": 15, "arch": "aarch64", "ui_language": "zh",
                               "catch_app": "catch-v1", "$geoip_disable": true,
                               "$process_person_profile": false } } ] }
```

An error request has the same shape with `install_id` as every record's `distinct_id` and
`$exception` records (see Errors).

- The common properties are recorded with each event when it happens, not when it is uploaded,
  and a batch holds only records whose recorded common properties are identical. Records from
  before an update or a language change, such as a panic sent after the next launch, therefore
  travel in a batch of their own and keep the version and language they happened under.
- At most 50 records per request. `uuid` is a random UUID per record, so PostHog can deduplicate a
  retried batch; `timestamp` is in whole seconds, so the two streams cannot be matched record by
  record on exact times.
- PostHog's answer decides what happens to the batch: 200 deletes it from the outbox; 400 means a
  broken client, so the batch is dropped; 413 halves it; 429, 5xx and network errors keep it for a
  later retry.
- No identifier or stored field links the two streams. PostHog can see the source IP in transit.
  The Catch project discards IP addresses before storing events and disables GeoIP enrichment.
  Timing and common properties can still suggest a link in small populations.

## Common properties

| Property | Values |
|---|---|
| `app_version` | the build's semver |
| `channel` | `dev`, `nightly`, `internal`, `stable` |
| `os` | `macos`, `windows`, `linux` |
| `os_major` | the OS major version as an integer (macOS 15, Windows 10 or 11) |
| `arch` | `aarch64`, `x86_64` |
| `ui_language` | `zh`, `en` |

Every record also carries `catch_app = "catch-v1"`, `$geoip_disable = true` and
`$process_person_profile = false`.

## Buckets

Numbers are sent only as these labels.

| Bucket | Labels |
|---|---|
| count | `0`, `1`, `2-5`, `6-20`, `21-100`, `101-500`, `501+` |
| duration | `<1s`, `1-3s`, `3-10s`, `10-30s`, `30s-2m`, `2m+` |
| rank | `1`, `2-3`, `4-10`, `11+` |

## Usage events (`distinct_id` is `anon_id`)

Each event exists to answer one of these questions; an event that answers none is not added.

1. Do new users get to their conversations? (first run, first sync)
2. Which features do people come back for? (open, search, preview, copy, continue)
3. Does continuing work in Catch succeed? (native chat, resume)
4. Is the first sync fast enough at real sizes?

<!-- generated:usage-events:start (cargo xtask gen) -->
| Event | When | Properties |
|---|---|---|
| `app_opened` | once per launch | none |
| `first_run_completed` | the first-run guide is finished | none |
| `launch_sync_completed` | the first successful sync of a launch | `duration` from the launch, `files` (count of session files seen), `unreadable_files` (count) |
| `source_location_chosen` | the user picks or resets an agent's session location | `agent`, `how`: `chosen`, `reset` |
| `conversation_opened` | a conversation is shown in the projects page | `agent`, `from`: the page the user was on (`home`, `projects`, `artifacts`, `prompts`, `search`, `settings`) |
| `search_performed` | a settled query other than the last one counted is searched (a sync reloading the results is not counted) | `results` (count) |
| `search_result_opened` | a search result is opened | `rank` within its section |
| `artifact_previewed` | a file other than the last one counted is previewed (a sync reloading the preview is not counted) | `shown`: `text`, `document`, `image`, `unavailable` |
| `context_copied` | context is put on the clipboard | `what`: `conversation`, `project`, `today`, `prompt` |
| `resumed_in_agent` | a conversation is handed to another agent | `agent` (the one it went to), `outcome`: `launched`, `failed` |
| `native_chat_turn_finished` | a native chat turn ends (ADR-0007) | `agent`, `outcome`: `completed`, `failed`, `stopped`, `lost`, `quit`, `duration` (absent when the start was before this launch) |
| `update_installed` | an in-app update ends: `failed` when its install fails, otherwise at the next launch, `installed` when the version changed and `failed` when it did not | `outcome`: `installed`, `failed` |
<!-- generated:usage-events:end -->

`agent` is an agent id of the registry (`claude-code`, `codex`, and each adapter added later);
any other value is sent as `other`. Periodic syncs are not reported: the desktop app syncs every
30 seconds, and the first sync of a launch answers question 4. The table is generated from
`catch_telemetry::catalog`.

## Errors (`distinct_id` is `install_id`)

Every `ERROR` code of [RUNTIME-LOGGING.md](RUNTIME-LOGGING.md) is sent once per occurrence the
runtime log records (its once-per-minute limit for each code and its attributes applies), as a PostHog `$exception` whose
exception type is the code (never a message) and whose `$exception_fingerprint` is the code and
its attributes, with `panic_at` reduced to its file: line numbers
move with unrelated edits and would split one issue across releases, so the full `file:line` is
kept as a property for locating the panic, not for grouping.

| Attribute | Values | On |
|---|---|---|
| `code` | the runtime-log code | every error |
| `cause` | a label made from the typed error, e.g. `damaged`, `sqlite_disk_full`, `io_permission_denied`; for unreadable sources `quarantined`, `permission_denied` or `unreadable`; for a skipped backup `low_disk_space`; for an unclean exit `source`, `archive` or `document` | `store.open_failed`, `store.newer_schema`, `store.migration_changed`, `store.backup_failed`, `store.backup_skipped`, `sync.failed`, `source.read_failed`, `runtime.unclean_exit`, `runtime.crash_isolated` |
| `agent` | the agent id, or `several` | `source.read_failed`, `runtime.unclean_exit`, `runtime.crash_isolated`, `sync.stalled` |
| `stage` | `open`, `discover`, `read`, `index`, `group`, `documents`, `backup`, `edits` | `sync.stalled` |
| `page` | `home`, `projects`, `artifacts`, `prompts`, `search`, `settings` | `ui.render_failed` |
| `panic_at` | repository-relative `file:line`, or `external` | `runtime.panic` |

The runtime log writes the same details (RUNTIME-LOGGING.md, "Details").

## Never sent

Conversation, prompt or answer text; titles; paths and file, project or directory names; search
terms; error messages, panic payloads and backtraces; host, device or user names; IP addresses;
credentials; anything read from an agent's files.

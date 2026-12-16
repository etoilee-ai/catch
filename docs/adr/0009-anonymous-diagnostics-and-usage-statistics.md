# ADR-0009: Anonymous diagnostics and usage statistics

- Status: proposed, 2026-11-24
- Contract: [docs/TELEMETRY.md](../TELEMETRY.md)

## Context

The team cannot see what fails on users' machines or which features are used. Runtime logs
([RUNTIME-LOGGING.md](../RUNTIME-LOGGING.md)) stay on the machine and hold only fixed codes. Catch
has no account, its window's CSP allows only IPC, and its screens are full of what users said to
their agents, so nothing may be collected from the WebView.

Catch has no accounts or identity secrets that require a relay. PostHog's project token is
a public write-only key. The Rust client restricts reports to the catalog below.

## Decisions

### 1. What may leave the machine

Only records built from the catalog in `docs/TELEMETRY.md`: an event name, closed enum values,
numbers put into fixed buckets, the common properties (version, channel, OS and its major
version, architecture, UI language), a random record ID and one of the two identifiers below.
Never conversation or prompt text, paths, file, project or agent-directory names, search terms,
error messages, panic payloads, backtraces, host or device names, or credentials. Session content
still never leaves the machine.

The WebView sends nothing itself: the UI has no analytics SDK, autocapture or session replay, and
its CSP keeps `connect-src` to IPC. The UI reports a usage event through a typed command whose
argument is a generated enum, so a free string cannot compile.

### 2. Two identifiers, no person

- `install_id`, a random UUID kept in the data directory, identifies diagnostics only. Settings
  shows its first eight characters as 诊断编号 so a user can quote it.
- `anon_id`, a separate random UUID, is the `distinct_id` of usage events.
- Diagnostics and usage are uploaded in separate requests on their own timers, each request
  carrying only its own identifier, with times in whole seconds. No identifier or stored field
  joins the two streams. PostHog receives both from the same IP address and discards it (section
  5); a statistical guess from times and common properties remains possible for very small
  populations, and the guarantee does not claim otherwise. Turning a switch off and on again
  replaces its identifier.
- No person profiles (`$process_person_profile: false`) and no device name. Adding accounts would require a separate identity decision.

### 3. Two switches

「上传错误诊断」 and 「发送使用情况统计」 in 设置 → 通用. Both streams default
off in all channels. Each requires a separate choice. Missing or unreadable
preferences mean off. There is no first-launch prompt. Turning a switch off
deletes that kind's unsent records at once. `CATCH_TELEMETRY=0` turns both off; dev builds and
tests never send. Before the stable channel sends anything, the person responsible for privacy
checks the opt-in controls in Settings and verifies that both privacy notices explain the
US destination and how PostHog handles IP addresses.

### 4. Delivery from Rust only

The foundation-layer crate, `catch-telemetry`, owns the catalog types, both identifiers, the
outbox and the uploader. It is the only crate allowed to depend on an HTTP client for telemetry
(`deny.toml` wrapper). The desktop supplies a sink that queues the engine's runtime-log errors in
`catch-telemetry`, starts the uploader and forwards the UI's `track` command. The engine only
works with fixed diagnostic codes and validated details. The CLI records and sends no telemetry,
and `cargo xtask check --only cli-deps` checks its dependency graph for the uploader and its clients.

- Records are appended to one file per stream under `telemetry/` in the data directory. One app
  runs per profile (ADR-0002 §7), so its threads share the files behind one mutex. Business
  results never wait for or depend on it.
- Each stream's uploader sends one batch of up to 50 records every 30 seconds after the previous
  one ends; the second stream starts half an interval after the first. Network errors, 5xx and 429 back off exponentially up to an hour. The
  outbox keeps at most 5 MiB and 7 days, dropping the oldest.
- The destination is compiled in from `CATCH_POSTHOG_TOKEN` and `CATCH_POSTHOG_HOST`, which the
  release workflows take from repository variables; a build without both records nothing, and
  release smoke runs set `CATCH_TELEMETRY=0`.
- A panic is appended synchronously from the panic hook and sent after the next launch.
- Native crash dumps and WebView content-process crashes beyond the existing runtime code are not
  collected.

### 5. Direct delivery to PostHog US

The Rust uploader sends batches directly to `https://us.i.posthog.com/batch/` over HTTPS.
Catch has no server-side credential to protect. The project token ships in the desktop binary.
The WebView has no access to it and makes no analytics requests.

PostHog sees the source IP during the connection. Enable **Discard client IP data** and
disable the GeoIP transformation in the Catch project. Each event also sets
`$geoip_disable: true` and `$process_person_profile: false`.

- Rust enums define the catalog. `cargo xtask gen` renders its tables in `docs/TELEMETRY.md`,
  and the generated check detects drift.
- A wrong usage event from a shipped client is dropped with PostHog's event ingestion filtering or
  a drop-events transformation. Transformations do not apply to Error Tracking exceptions, so a
  wrong error attribute is fixed only by a client release.
- Anyone who extracts the project token can submit events. Treat counts as estimates and
  monitor ingestion volume.
- Changing the host, region, or token requires a new build. Existing installations keep their
  compiled destination until updated. Revisit this decision if authentication ever requires
  a server-side secret.

### 6. Errors go to Error Tracking

Every `ERROR` runtime-log code is sent as a PostHog `$exception` with `distinct_id = install_id`
and a fingerprint of the code and its attributes (a panic's file but not its line, which moves
with unrelated edits), so issues group, can be assigned, and alert on
first sight or a spike. Codes alone cannot locate a failure, so errors gain closed attributes:
a cause label made from the typed error (store, SQLite or IO kind), the agent, the UI page, and
for a panic the workspace-relative `file:line` of the panic site (any location outside the
workspace becomes `external`). The local
runtime log documents and records the same attributes. `INFO` codes are not sent; health comes from
usage events.

### 7. One PostHog project, alerts in PostHog

Use a dedicated Catch project. Before configuring a build, verify its US ingestion host and
the privacy settings in [the release guide](../release.md#posthog). Filter dashboards
and Error Tracking alerts by `catch_app = "catch-v1"` and `channel`. Configure alert
destinations in PostHog, outside the client.

## Consequences

- `AGENTS.md` and `docs/ARCHITECTURE.md` name these records as the only data Catch sends about
  its use. Adding an event or value means changing the catalog and regenerating; it ships with
  the release that uses it.
- Keep diagnostics and usage separate when building dashboards and configuring alerts.

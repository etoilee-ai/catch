# Claude Code 2.1.337

`projects/example-demo/request-route.jsonl` is line 1 of the main session from the
2026-12-05 offline recording made with the agent format harness. The session ID was replaced using `cargo xtask fixture`.

The `api-request-route` record describes a provider and credential category, not a credential
value or a conversation turn. The official 2.1.337 Linux npm binary writes these as route metadata
and restricts credential categories to `login`, `key`, `token`, `cloud`, `gateway` and `none`
(with `unrecorded`/`other` sentinels). The recording used a custom loopback endpoint.
Catch intentionally emits no indexed event or history item; its existing archive reduction
replaces the provider and credential strings with length/hash markers.

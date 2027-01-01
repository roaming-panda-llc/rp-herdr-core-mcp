# rp-herdr-core-mcp

A single-operator MCP adapter for Herdr Core on macOS or Linux. It connects an
authenticated client to the Core hosts in the operator's configuration.

## Quick start

Use Node.js 22+ and an existing Herdr Core installation.

```sh
npm ci --ignore-scripts
npm run check
npm run test:integration
```

Copy an [example config](examples/) outside the repository and set its actual
Core socket or named host connections. Start with
`node src/index.js /absolute/path/to/config.json`. For stdio clients, invoke
Node directly. `node scripts/inspect-core.js /absolute/path/to/config.json`
reports which Core and protocol the adapter can reach.

## Core operations

- `list_hosts`, `list_sessions`, and `read_output` list the configured hosts,
  list terminals, and read a screen or requested history lines.
- `create_session` launches a native `argv` in `cwd`. Supply a request ID for
  reconciliation and optionally a name or Herdr workspace ID. Existing configured
  profile and project aliases also work.
- `send_prompt` sends text using Core's submission behavior. The optional
  `force` and `if_status` fields set the corresponding native options.
- `keys` accepts a single `key` or an ordered `keys` array. Core interprets the
  key names.
- `control_terminal_lifecycle` invokes Core's terminal termination or removal.
- `native_exec` executes argv through the selected Core and returns its command result.
- `core_call` calls an advertised Core JSON-RPC method with its native
  parameters. Use the Core method's own request and response contract.

Example `create_session` arguments:

```json
{"host":"workstation","argv":["pi"],"cwd":"/absolute/project","request_id":"pi-jig-001"}
```

The adapter routes calls to the named Core and uses its native action semantics.
Legacy adapter policy fields in config files are accepted for compatibility and
do not gate terminal operations. For a connection whose result is lost, read
back Core state before deciding whether to repeat an operation.

## Wakes and Events

[Events](EVENTS.md) documents the wake bridge, subscription state, and delivery
behavior. Keep an existing deployment's event store, tunnel identity, and
configured host identities when upgrading the adapter.

## Connection setup

[Multi-host configuration](MULTIHOST.md) covers Unix sockets and SSH bridges.
For HTTP, the adapter binds to loopback and uses the existing bearer token,
configured HTTPS origin, and host/origin checks. The authenticated client has
the capabilities of the configured Core account. Stdio uses the process's
existing access to Core.

[Operator handoff](AGENT-HANDOFF.md) covers installation and rollback.

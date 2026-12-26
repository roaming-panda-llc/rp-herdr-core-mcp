# Terminal controls

The adapter exposes two control tools. Each host has its
own configuration and pinned Core ID. Existing `escape` configuration fields
are ignored. The `press_escape` tool has been removed.

## Menu keys

`keys` takes the host, terminal address, action ID, one key, and
`inspected_and_authorized: true`. Keys are `up`, `down`, `left`, `right`, `tab`,
`space`, and `enter`. The matching `menu` configuration binds the action ID,
key, terminal creation time, PID, reported state, full screen hash, and
expiry. Use `null` when Core reports no state. The configuration action value is `interact-nonapproval-menu`.

Enter and Space also match a unique `selection_text` in the complete screen.
The selection marker needs to represent the selection in the terminal text.
An action can supply `screen_rows: { "start": 20, "end": 40 }` to hash only
the dialog rows. Offsets are zero-based and `end` is exclusive. The SHA-256
input is the selected rows joined by a newline. The full screen must be
available and the unique selection marker must be inside those rows.
Styling or cursor position alone is absent from the text snapshot.

The adapter checks the terminal, screen, and terminal again before calling
`terminal.keys`. The Core handshake must advertise this method. Core acknowledgment reports delivery. The tool leaves the
menu outcome unverified. State and lifetime can change after the final check.
A post-dispatch error has unknown delivery. The in-process action ledger
prevents a duplicate attempt during that adapter process's lifetime.

## Terminal lifecycle

On Herdr Core 0.1.18, `control_terminal_lifecycle` takes the host, terminal, action ID, and
`inspected_and_authorized: true`, together with `terminate` or
`remove_finished`. The matching `lifecycle` configuration identifies the
terminal lifetime, PID, state, complete screen hash, expiry, and action.

A terminate action can affect the root program and its local and remote
descendants. It requires the configured
`termination_scope: "root-and-all-local-remote-descendants"` and rejects
known live descendants. A remove action targets a finished record and
deletes its saved screen and uploaded-file directory. It requires
`remove_terminal_artifacts: true`. Both action records include
`work_preserved: true`, `accept_nonatomic_targeting: true`,
`include_process_tree: true`, and `purpose: "explicit-user-request"`.

The response checks the Core record after dispatch. It leaves OS process
exit, remote-descendant exit, and desktop window closure unverified.
A post-dispatch error has unknown outcome.

## Configuration and validation

The menu and lifecycle sections are disabled by default. They are independent
of the Events scope, which remains bound to the configured host and Core
identity. Previous adapter versions require removing sections they do not
recognize when rolling back.

Run the unit and integration suites with `npm run check` and
`npm run test:integration`. On Linux, the optional harness runs against a
disposable Core instance and verifies the bytes received by its PTY:

```sh
node scripts/validate-controls-pty.mjs /absolute/path/to/herdr-core
node scripts/validate-controls-pty.mjs /absolute/path/to/herdr-core --lifecycle
```

# Core controls

The MCP tool names map to Herdr Core operations.

| MCP tool | Core method |
| --- | --- |
| `send_prompt` | `terminal.send` |
| `keys` | `terminal.keys` |
| `control_terminal_lifecycle` with `terminate` | `terminal.kill` |
| `control_terminal_lifecycle` with `remove_finished` | `terminal.rm` |
| `create_session` | `terminal.run` and creation readback |
| `core_call` | The advertised method selected by the caller |

Pass a host when more than one is configured. Use the terminal identifier or name
accepted by that Core. For example, `{"terminal":"t14j","keys":["esc","enter"]}`
delivers the two keys in order. Core handles keyboard encoding. To verify an
input or lifecycle change, read the screen or list terminals afterward.

To check real keyboard encoding against a disposable Linux Core, run
`node scripts/validate-controls-pty.mjs /absolute/path/to/herdr-core --lifecycle`.

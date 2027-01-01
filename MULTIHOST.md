# Connect to multiple Herdr cores

Configure a named host map and an existing `defaultHost`. Each host selects a
Core identity and a Unix or SSH connection. See [the example](examples/config.multihost.json).
A host name in an MCP call selects that configured host.

- Unix connects to the configured local socket.
- SSH launches the configured `hc connect` using its session, SSH identity, and
  known host keys. The SSH bridge can start the remote Core if it is down.

Launch with the same `argv` and working directory used by Core. If an installation
already has profile, project, variant, and desktop workspace aliases, those can
still be used for convenience. The native `workspace` argument takes a Herdr
workspace ID directly. Keep the same creation request ID when investigating a
lost creation response.

Use `list_hosts` to check Core availability independently per host, and
`core_call` for an advertised native operation that has no dedicated MCP tool.

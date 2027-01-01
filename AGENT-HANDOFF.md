# Install and update the Herdr Core adapter

1. Use a separate install directory. Run `npm ci --ignore-scripts`,
   `npm run check`, and `npm run test:integration`.
2. Validate the configured Core endpoints with `node scripts/inspect-core.js
   /absolute/path/to/config.json`. Keep the current SSH identity, private
   configuration, and Events state with the deployment.
3. Point the existing MCP service at the new install. Restart the adapter service
   and verify native tools, host discovery, and Events availability over the
   existing connection. Existing Core terminals run independently of the adapter.
4. To roll back, point the service at the previous install and restart the adapter.

Keep live config files, credentials, endpoint identities, and terminal screen
captures outside the published source. See [Controls](CONTROLS.md) for native
input and lifecycle calls.

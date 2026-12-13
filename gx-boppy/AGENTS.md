# Boppy on Umbrel

The Boppy repository builds both the app and its shared desktop for amd64 and
arm64. Render this package from the tested OCI indexes for the same revision.
Update both manifests together. Pin the app, database initializer, desktop and
PostgreSQL by verified digest. Use only synthetic data for the gallery. Keep
personal mascot artwork on the owner's device, outside this repository.

Keep the app ID, all six entropy labels, storage paths and gateway data stable.
Keep rendered credentials private. The panel on 8480 only gives instructions.
Private Tailscale Serve on 8480 forwards to 127.0.0.1:13480. The hooks must
refuse conflicts and remove only their own mapping. Keep PostgreSQL on the
storage network. Only the app and desktop share the desktop network.
Keep the Docker socket and host ports out of the desktop.

Before updating, make a consistent backup of PostgreSQL, app, integration
and desktop data with the app stopped. Preserve ownership and the seed.
After installing, check the certificate, the configured HTTPS origin, health
and anonymous access denial. Verify the origin observer after the first minute.
Use an authorized test account to check the desktop, keyboard, screen handback
and persistence. Only the owner may set up WorkOS and pair WhatsApp.

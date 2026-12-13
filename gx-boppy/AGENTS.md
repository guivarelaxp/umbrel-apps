# Boppy on Umbrel

The Boppy repository builds and tests the two native images and renders this
package. Update both manifests together. Pin the app, database initializer and
PostgreSQL images by verified digest. Use synthetic data for both screenshots.

Keep the app ID, the four entropy labels, the database path, the app directory
and the gateway data stable. Do not publish rendered credentials. The panel on
8480 only gives instructions. Private Tailscale Serve on 8480 forwards to
127.0.0.1:13480. The hooks must refuse conflicts and remove only their own
mapping. Keep PostgreSQL private. No container needs the Docker socket.

After installing, verify the HTTPS certificate and the callback host on the
setup page. Check /api/health and confirm /api/state refuses an anonymous
request. Restart Boppy alone and repeat after the first minute to verify the
origin observer. Only the owner may set up WorkOS and pair WhatsApp. Back up
both storage directories consistently with the app stopped before an update.

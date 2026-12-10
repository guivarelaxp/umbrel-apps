#!/usr/bin/env bash

# Umbrel provides derive_entropy from its private per-device seed.
# Purpose-separated values stay stable across restarts and never enter Git.
_rakazo_hex() {
  derive_entropy "${EXPORTS_APP_ID}-$1" | openssl dgst -sha256 | awk '{print $NF}'
}

export APP_RAKAZO_POSTGRES_PASSWORD="$(_rakazo_hex "postgres-owner" | cut -c1-32)"
export APP_RAKAZO_POSTGRES_APP_PASSWORD="$(_rakazo_hex "postgres-app" | cut -c1-32)"
export APP_RAKAZO_BETTER_AUTH_SECRET="$(_rakazo_hex "better-auth-secret")"
export APP_RAKAZO_ENCRYPTION_KEY="$(_rakazo_hex "encryption-key")"
export APP_RAKAZO_SCREEN_PROXY_SECRET="$(_rakazo_hex "screen-proxy-secret")"
export APP_RAKAZO_SUPERVISOR_TOKEN="$(_rakazo_hex "supervisor-token")"
export APP_RAKAZO_OWNER_PASSWORD="$(_rakazo_hex "owner-password" | cut -c1-32)"
unset -f _rakazo_hex

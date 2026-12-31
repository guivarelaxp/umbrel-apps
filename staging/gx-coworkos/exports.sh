#!/usr/bin/env bash

# Umbrel provides derive_entropy from its private per-device seed. The value is
# stable across restarts and never enters Git or the image. Used only for a
# fresh installation; a migrated instance preserves its existing owner password.
export APP_COWORKOS_OWNER_PASSWORD="$(derive_entropy "${EXPORTS_APP_ID}-owner-password" | cut -c1-32)"

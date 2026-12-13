#!/usr/bin/env bash
# Sourced by Umbrel. Never enable tracing or export its seed.
boppy_exports() {
  local purpose raw result
  local -A seen=() values=()
  [[ "${EXPORTS_APP_ID:-}" == gx-boppy ]] || return 1
  for purpose in ADMIN DB INSTALL VAULT DESKTOP SCREEN; do
    raw="$(derive_entropy "${EXPORTS_APP_ID}-${purpose}-v1")" || return 1
    [[ -n "$raw" ]] || return 1
    result="$(printf '%s' "$raw" | sha256sum)" || return 1
    result="${result%% *}"
    [[ "$result" =~ ^[a-f0-9]{64}$ && -z "${seen[$result]:-}" ]] || return 1
    seen[$result]=1
    values[$purpose]="$result"
  done
  for purpose in ADMIN DB INSTALL VAULT DESKTOP SCREEN; do
    export "APP_BOPPY_${purpose}=${values[$purpose]}"
  done
}
unset APP_BOPPY_ADMIN APP_BOPPY_DB APP_BOPPY_INSTALL APP_BOPPY_VAULT APP_BOPPY_DESKTOP APP_BOPPY_SCREEN
boppy_exports || return 1
unset -f boppy_exports

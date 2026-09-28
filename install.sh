#!/usr/bin/env bash

set -Eeuo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="$ROOT_DIR/dist/context-overflow"

log() {
  printf '[context-overflow] %s\n' "$*"
}

fail() {
  printf '[context-overflow] error: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "required command not found: $1"
}

make_scripts_executable() {
  chmod u+x "$ROOT_DIR/install.sh" 2>/dev/null || true

  if [[ -d "$ROOT_DIR/scripts" ]]; then
    while IFS= read -r -d '' script; do
      chmod u+x "$script"
    done < <(find "$ROOT_DIR/scripts" -type f -name '*.sh' -print0)
  fi
}

install_copilot_plugin() {
  if ! command -v copilot >/dev/null 2>&1; then
    return 1
  fi

  log "Registering the local marketplace with GitHub Copilot CLI"
  copilot --no-auto-update plugin marketplace add "$ROOT_DIR"
  log "Installing the Context Overflow plugin in GitHub Copilot CLI"
  copilot --no-auto-update plugin install context-overflow@context-overflow-local
  copilot --no-auto-update plugin list
  return 0
}

install_agency_plugin() {
  if ! command -v agency >/dev/null 2>&1; then
    return 1
  fi

  log "Installing the Context Overflow plugin in Agency"
  agency --no-aec plugin install "local:$PLUGIN_DIR" \
    --engine copilot \
    --cache-policy skip \
    --fetch-mode foreground \
    --update-check-ttl 0
  agency --no-aec plugin list --engine copilot

  local extension_dir="$HOME/.copilot/extensions/context-overflow"
  local entrypoint="$PLUGIN_DIR/com.github.copilot/extensions/context-overflow/extension.mjs"
  local entrypoint_uri

  [[ -f "$entrypoint" ]] || fail "built extension was not found: $entrypoint"

  log "Creating the Agency extension bridge"
  mkdir -p "$extension_dir"
  entrypoint_uri="$(node -e \
    'const { pathToFileURL } = require("node:url"); console.log(pathToFileURL(process.argv[1]).href)' \
    "$entrypoint")"
  printf 'import "%s";\n' "$entrypoint_uri" > "$extension_dir/extension.mjs"
  return 0
}

main() {
  cd "$ROOT_DIR"
  make_scripts_executable

  require_command node
  require_command npm

  log "Installing npm dependencies"
  npm install

  log "Building the distributable plugin"
  npm run build
  [[ -d "$PLUGIN_DIR" ]] || fail "plugin build did not create $PLUGIN_DIR"

  local installed_host=0

  if install_copilot_plugin; then
    installed_host=1
  else
    log "GitHub Copilot CLI was not found; skipping its plugin installation"
  fi

  if install_agency_plugin; then
    installed_host=1
  else
    log "Agency was not found; skipping its plugin installation"
  fi

  if [[ "$installed_host" -eq 0 ]]; then
    fail "neither 'copilot' nor 'agency' was found; install a supported host and run this script again"
  fi

  log "Installation complete. Restart the host before starting a new session."
}

main "$@"

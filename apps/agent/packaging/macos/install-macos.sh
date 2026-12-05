#!/usr/bin/env bash
# FMKAL Cloud v2 — macOS (Apple Silicon arm64 / Intel amd64) Storage Agent Installer
# Usage:
#   ./install-macos.sh
#   FMKAL_AGENT_VERSION=v2.0.1.0 ./install-macos.sh
#   curl -fsSL https://github.com/ladoxx/Fmkal-cloud/releases/latest/download/install-macos.sh | bash

set -euo pipefail

REPO="${FMKAL_GITHUB_REPO:-ladoxx/Fmkal-cloud}"
VERSION="${FMKAL_AGENT_VERSION:-latest}"
INSTALL_DIR="${FMKAL_INSTALL_DIR:-$HOME/.local/bin}"
BIN_PATH="${INSTALL_DIR}/fmkal-agent"
LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="${LAUNCH_AGENTS_DIR}/com.fmkal.agent.plist"
LOG_PATH="$HOME/Library/Logs/fmkal-agent.log"
LABEL="com.fmkal.agent"

log()  { printf '[fmkal-agent] %s\n' "$*"; }
warn() { printf '[fmkal-agent] WARNING: %s\n' "$*" >&2; }
die()  { printf '[fmkal-agent] ERROR: %s\n' "$*" >&2; exit 1; }

detect_arch() {
  local raw_arch
  raw_arch="$(uname -m)"
  case "${raw_arch}" in
    arm64)
      printf 'arm64'
      ;;
    x86_64)
      printf 'amd64'
      ;;
    *)
      die "Unsupported macOS architecture: ${raw_arch}. Supported: arm64 (Apple Silicon), x86_64 (Intel)."
      ;;
  esac
}

find_agent_source_dir() {
  local script_dir=""
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    if [ -f "${script_dir}/../../go.mod" ] && [ -d "${script_dir}/../../cmd/fmkal-agent" ]; then
      (cd "${script_dir}/../.." && pwd)
      return 0
    fi
  fi
  if [ -f "./go.mod" ] && [ -d "./cmd/fmkal-agent" ]; then
    pwd
    return 0
  fi
  if [ -f "./apps/agent/go.mod" ] && [ -d "./apps/agent/cmd/fmkal-agent" ]; then
    (cd "./apps/agent" && pwd)
    return 0
  fi
  return 1
}

install_binary() {
  local arch="$1"
  local tmp_dir
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "${tmp_dir}"' RETURN

  mkdir -p "${INSTALL_DIR}"

  local src_dir=""
  if command -v go >/dev/null 2>&1 && src_dir="$(find_agent_source_dir)"; then
    log "Go toolchain detected and local source found at ${src_dir}; building pure-Go binary (darwin/${arch})..."
    (
      cd "${src_dir}"
      CGO_ENABLED=0 GOOS=darwin GOARCH="${arch}" go build -trimpath -ldflags="-s -w" -o "${tmp_dir}/fmkal-agent" ./cmd/fmkal-agent
    )
  else
    local asset="fmkal-agent-darwin-${arch}"
    local base_url
    if [ "${VERSION}" = "latest" ]; then
      base_url="https://github.com/${REPO}/releases/latest/download"
    else
      base_url="https://github.com/${REPO}/releases/download/${VERSION}"
    fi

    log "Downloading ${asset} from ${base_url}..."
    curl -fsSL --retry 3 --retry-delay 2 -o "${tmp_dir}/fmkal-agent" "${base_url}/${asset}"

    if command -v shasum >/dev/null 2>&1; then
      if curl -fsSL -o "${tmp_dir}/SHA256SUMS.txt" "${base_url}/SHA256SUMS.txt" 2>/dev/null; then
        local expected
        expected="$(awk -v file="${asset}" '$2 == file || $2 == ("*" file) { print $1; exit }' "${tmp_dir}/SHA256SUMS.txt")"
        if [ -n "${expected}" ]; then
          local actual
          actual="$(shasum -a 256 "${tmp_dir}/fmkal-agent" | awk '{print $1}')"
          if [ "${actual}" != "${expected}" ]; then
            die "SHA256 checksum mismatch for ${asset} (expected ${expected}, got ${actual})"
          fi
          log "SHA256 checksum verified."
        fi
      else
        warn "Could not fetch SHA256SUMS.txt; skipping checksum verification."
      fi
    fi
  fi

  install -m 0755 "${tmp_dir}/fmkal-agent" "${BIN_PATH}"
  log "Installed binary to ${BIN_PATH}"
}

install_launch_agent() {
  mkdir -p "${LAUNCH_AGENTS_DIR}" "$HOME/Library/Logs"

  local local_plist=""
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    local script_dir
    script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    if [ -f "${script_dir}/com.fmkal.agent.plist" ]; then
      local_plist="${script_dir}/com.fmkal.agent.plist"
    fi
  fi

  if [ -n "${local_plist}" ]; then
    sed "s|__HOME__|${HOME}|g" "${local_plist}" > "${PLIST_PATH}"
  else
    cat > "${PLIST_PATH}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${LABEL}</string>

    <key>ProgramArguments</key>
    <array>
        <string>${BIN_PATH}</string>
        <string>start</string>
    </array>

    <key>RunAtLoad</key>
    <true/>

    <key>KeepAlive</key>
    <true/>

    <key>ProcessType</key>
    <string>Background</string>

    <key>StandardOutPath</key>
    <string>${LOG_PATH}</string>

    <key>StandardErrorPath</key>
    <string>${LOG_PATH}</string>

    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${INSTALL_DIR}</string>
    </dict>
</dict>
</plist>
EOF
  fi

  # If user customized INSTALL_DIR and template was used, replace binary path
  if [ "${BIN_PATH}" != "${HOME}/.local/bin/fmkal-agent" ]; then
    sed -i '' "s|${HOME}/.local/bin/fmkal-agent|${BIN_PATH}|g" "${PLIST_PATH}"
  fi

  log "Wrote LaunchAgent plist to ${PLIST_PATH}"

  local uid
  uid="$(id -u)"
  launchctl bootout "gui/${uid}" "${PLIST_PATH}" >/dev/null 2>&1 || true
  if launchctl bootstrap "gui/${uid}" "${PLIST_PATH}" >/dev/null 2>&1; then
    log "Loaded LaunchAgent via launchctl bootstrap (gui/${uid})."
  elif launchctl load -w "${PLIST_PATH}" >/dev/null 2>&1; then
    log "Loaded LaunchAgent via launchctl load."
  else
    warn "Could not load LaunchAgent automatically. Load it manually with: launchctl load -w \"${PLIST_PATH}\""
  fi
}

main() {
  local arch
  arch="$(detect_arch)"
  log "Detected platform: darwin/${arch}"

  install_binary "${arch}"
  install_launch_agent

  local version_out
  version_out="$("${BIN_PATH}" version 2>/dev/null || echo "fmkal-agent")"
  log "Ready: ${version_out}"

  case ":${PATH}:" in
    *":${INSTALL_DIR}:"*) ;;
    *)
      warn "${INSTALL_DIR} is not in your PATH. Add this to ~/.zshrc:"
      printf '  export PATH="%s:$PATH"\n\n' "${INSTALL_DIR}"
      ;;
  esac

  cat <<EOF

====================================================================
 FMKAL Cloud v2 Storage Agent installed successfully on macOS!
====================================================================

Next steps:
  1. Pair this Mac (generate a code in FMKAL Cloud web panel):
     ${BIN_PATH} pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "$(scutil --get ComputerName 2>/dev/null || hostname)"

  2. Authorize one or more local folders:
     ${BIN_PATH} add-folder "$HOME/Documents/FMKAL" --label "Mac Documents"

  3. Restart the LaunchAgent after pairing:
     launchctl kickstart -k "gui/$(id -u)/${LABEL}"

  4. View live logs:
     tail -f "${LOG_PATH}"
====================================================================
EOF
}

main "$@"

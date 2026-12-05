#!/usr/bin/env bash
# FMKAL Cloud v2 — Linux & Raspberry Pi (amd64 / arm64) Storage Agent Installer
# Usage:
#   ./install-linux.sh
#   FMKAL_AGENT_VERSION=v2.0.1.2 ./install-linux.sh
#   FMKAL_SKIP_VERIFY=1 ./install-linux.sh
#   curl -fsSL https://github.com/ladoxx/Fmkal-cloud/releases/latest/download/install-linux.sh | bash

set -euo pipefail

REPO="${FMKAL_GITHUB_REPO:-ladoxx/Fmkal-cloud}"
VERSION="${FMKAL_AGENT_VERSION:-latest}"
INSTALL_DIR="${FMKAL_INSTALL_DIR:-$HOME/.local/bin}"
BIN_PATH="${INSTALL_DIR}/fmkal-agent"
SYSTEMD_USER_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
SERVICE_PATH="${SYSTEMD_USER_DIR}/fmkal-agent.service"
TMP_DIR=""

trap 'if [ -n "${TMP_DIR:-}" ]; then rm -rf "${TMP_DIR}"; fi' EXIT

log()  { printf '[fmkal-agent] %s\n' "$*"; }
warn() { printf '[fmkal-agent] WARNING: %s\n' "$*" >&2; }
die()  { printf '[fmkal-agent] ERROR: %s\n' "$*" >&2; exit 1; }

detect_arch() {
  local raw_arch
  raw_arch="$(uname -m)"
  case "${raw_arch}" in
    x86_64|amd64)
      printf 'amd64'
      ;;
    aarch64|arm64)
      printf 'arm64'
      ;;
    *)
      die "Unsupported CPU architecture: ${raw_arch}. Supported: x86_64 (amd64), aarch64/arm64 (arm64)."
      ;;
  esac
}

download_file() {
  local url="$1"
  local dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --retry-delay 2 -o "${dest}" "${url}"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "${dest}" "${url}"
  else
    die "Neither 'curl' nor 'wget' is installed. Please install curl or wget and retry."
  fi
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
  TMP_DIR="$(mktemp -d)"

  mkdir -p "${INSTALL_DIR}"

  local src_dir=""
  if command -v go >/dev/null 2>&1 && src_dir="$(find_agent_source_dir)"; then
    log "Go toolchain detected and local source found at ${src_dir}; building pure-Go binary (linux/${arch})..."
    (
      cd "${src_dir}"
      CGO_ENABLED=0 GOOS=linux GOARCH="${arch}" go build -trimpath -ldflags="-s -w" -o "${TMP_DIR}/fmkal-agent" ./cmd/fmkal-agent
    )
  else
    local asset="fmkal-agent-linux-${arch}"
    local base_url
    if [ "${VERSION}" = "latest" ]; then
      base_url="https://github.com/${REPO}/releases/latest/download"
    else
      base_url="https://github.com/${REPO}/releases/download/${VERSION}"
    fi

    log "Downloading ${asset} from ${base_url}..."
    download_file "${base_url}/${asset}" "${TMP_DIR}/fmkal-agent"

    if [ "${FMKAL_SKIP_VERIFY:-0}" = "1" ]; then
      warn "FMKAL_SKIP_VERIFY=1 set; skipping SHA256 checksum verification."
    else
      local hash_cmd=""
      if command -v sha256sum >/dev/null 2>&1; then
        hash_cmd="sha256sum"
      elif command -v shasum >/dev/null 2>&1; then
        hash_cmd="shasum"
      else
        die "Neither 'sha256sum' nor 'shasum' is available to verify ${asset}. Install coreutils/shasum or set FMKAL_SKIP_VERIFY=1 to bypass."
      fi

      if ! download_file "${base_url}/SHA256SUMS.txt" "${TMP_DIR}/SHA256SUMS.txt"; then
        die "Failed to download ${base_url}/SHA256SUMS.txt for SHA256 verification. Set FMKAL_SKIP_VERIFY=1 to bypass (not recommended)."
      fi

      local expected
      expected="$(awk -v file="${asset}" '$2 == file || $2 == ("*" file) { print tolower($1); exit }' "${TMP_DIR}/SHA256SUMS.txt")"
      if [ -z "${expected}" ]; then
        die "SHA256SUMS.txt does not contain an entry for ${asset}. Set FMKAL_SKIP_VERIFY=1 to bypass (not recommended)."
      fi

      local actual
      if [ "${hash_cmd}" = "sha256sum" ]; then
        actual="$(sha256sum "${TMP_DIR}/fmkal-agent" | awk '{print tolower($1)}')"
      else
        actual="$(shasum -a 256 "${TMP_DIR}/fmkal-agent" | awk '{print tolower($1)}')"
      fi

      if [ "${actual}" != "${expected}" ]; then
        die "SHA256 checksum mismatch for ${asset} (expected ${expected}, got ${actual})"
      fi
      log "SHA256 checksum verified."
    fi
  fi

  install -m 0755 "${TMP_DIR}/fmkal-agent" "${BIN_PATH}"
  log "Installed binary to ${BIN_PATH}"
}

install_systemd_service() {
  mkdir -p "${SYSTEMD_USER_DIR}"

  local local_unit=""
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    local script_dir
    script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    if [ -f "${script_dir}/fmkal-agent.service" ]; then
      local_unit="${script_dir}/fmkal-agent.service"
    fi
  fi

  if [ -n "${local_unit}" ]; then
    cp "${local_unit}" "${SERVICE_PATH}"
  else
    cat > "${SERVICE_PATH}" <<'EOF'
[Unit]
Description=FMKAL Cloud v2 Storage Agent
Documentation=https://github.com/ladoxx/Fmkal-cloud
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=%h/.local/bin/fmkal-agent start
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
LockPersonality=true
RestrictRealtime=true
StandardOutput=journal
StandardError=journal
SyslogIdentifier=fmkal-agent

[Install]
WantedBy=default.target
EOF
  fi

  # If user customized INSTALL_DIR, update ExecStart accordingly.
  if [ "${INSTALL_DIR}" != "$HOME/.local/bin" ]; then
    sed -i "s|^ExecStart=.*|ExecStart=${BIN_PATH} start|" "${SERVICE_PATH}"
  fi

  log "Installed systemd user unit to ${SERVICE_PATH}"

  if command -v systemctl >/dev/null 2>&1; then
    if systemctl --user daemon-reload >/dev/null 2>&1; then
      systemctl --user enable fmkal-agent.service >/dev/null 2>&1 || warn "Could not enable fmkal-agent.service automatically."
      log "Enabled systemd user service (fmkal-agent.service)."
    else
      warn "systemd user session is not active in this shell. Run 'systemctl --user daemon-reload && systemctl --user enable fmkal-agent.service' from a user session."
    fi
  else
    warn "'systemctl' not found; skipped systemd unit enablement."
  fi
}

main() {
  local arch
  arch="$(detect_arch)"
  log "Detected platform: linux/${arch}"

  install_binary "${arch}"
  install_systemd_service

  local version_out
  version_out="$("${BIN_PATH}" version 2>/dev/null || echo "fmkal-agent")"
  log "Ready: ${version_out}"

  case ":${PATH}:" in
    *":${INSTALL_DIR}:"*) ;;
    *)
      warn "${INSTALL_DIR} is not in your PATH. Add this to ~/.bashrc or ~/.profile:"
      printf '  export PATH="%s:$PATH"\n\n' "${INSTALL_DIR}"
      ;;
  esac

  cat <<EOF

====================================================================
 FMKAL Cloud v2 Storage Agent installed successfully!
====================================================================

Next steps:
  1. Pair this device (generate a code in FMKAL Cloud web panel):
     ${BIN_PATH} pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "$(hostname)"

  2. Authorize one or more local folders:
     ${BIN_PATH} add-folder /path/to/your/folder --label "My Folder"

  3. Start the background service:
     systemctl --user start fmkal-agent.service
     systemctl --user status fmkal-agent.service

  4. (Optional — Raspberry Pi / headless servers) Keep running after logout:
     sudo loginctl enable-linger "$USER"

  5. View live logs:
     journalctl --user -u fmkal-agent.service -f
====================================================================
EOF
}

main "$@"

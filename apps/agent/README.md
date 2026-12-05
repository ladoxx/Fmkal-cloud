# FMKAL Cloud v2 — Go Storage Agent (`fmkal-agent`)

**Version:** `2.0.1.0`  
**Zero external dependencies** — 100% pure Go 1.22+ standard library (`CGO_ENABLED=0`).  
**Supported Platforms:** Windows (`amd64`), macOS (`arm64` Apple Silicon & `amd64` Intel), Linux (`amd64`), Raspberry Pi 64-bit (`linux/arm64`), and Docker (`1001:1001` non-root).

---

## TR / Özellikler & Güvenlik Mimarisi

`fmkal-agent`, bilgisayarınız, sunucunuz veya Raspberry Pi cihazınızdaki **sadece sizin izin verdiğiniz** klasörleri FMKAL Cloud v2 hesabınıza güvenli biçimde bağlayan hafif depolama ajanıdır.

- **Yerel Öncelikli İzin (Local-First Consent):** Sunucu bir klasörü aktif etse bile, o klasör yerel `~/.fmkal-agent/config.json` dosyasında (`add-folder`) yetkilendirilmediyse ajan **asla** taramaz veya açmaz.
- **Sıkı Klasör İzolasyonu (`fsjail`):** `filepath.Abs` + `filepath.EvalSymlinks` kontrolleri ile `..` dizin çıkışı (path traversal), mutlak yollar, kontrol karakterleri ve dışarıyı gösteren symlink kaçışları (symlink escape) tamamen engellenir.
- **Ed25519 Cihaz Kimliği:** Eşleştirme sırasında cihazda benzersiz bir Ed25519 anahtar çifti üretilir; özel anahtar yalnızca `~/.fmkal-agent/config.json` (`0600`) içinde kalır. WebSocket oturumları `<deviceId>:<nonce>` imzasıyla doğrulanır.
- **Uçtan Uca Şifreli Aktarım (E2E):** X25519 anahtar anlaşması + AES-256-GCM ile güvenli dosya aktarımı ve STUN/P2P sinyalleme desteği.
- **Normal Okunabilir Dosyalar:** Diskinizdeki dosyalar olduğu gibi normal dosya formatında tutulur; harici bağımlılık veya CGO gerekmez.

---

## Platform Setup Guides / Platform Kurulum Rehberleri

### Windows (`windows/amd64`, PowerShell 5.1+, No Admin Required)

Installs `fmkal-agent.exe` into `%LOCALAPPDATA%\FMKALAgent`, adds it to your User `PATH`, and registers a hidden logon Scheduled Task (`FMKALStorageAgent`) without requiring Administrator privileges.

```powershell
# One-line install from GitHub Releases:
irm https://github.com/ladoxx/Fmkal-cloud/releases/latest/download/install-windows.ps1 | iex

# Or run from a local checkout (builds from source if Go is installed):
.\apps\agent\packaging\windows\install-windows.ps1

# Optional: skip registering the logon Scheduled Task
.\apps\agent\packaging\windows\install-windows.ps1 -SkipStartupTask
```

Pair, authorize a folder, and start:

```powershell
fmkal-agent pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "$env:COMPUTERNAME"
fmkal-agent add-folder D:\Photos --label "Photos"
Start-ScheduledTask -TaskName "FMKALStorageAgent"
```

---

### macOS (`darwin/arm64` Apple Silicon & `darwin/amd64` Intel)

Detects Apple Silicon (`arm64`) vs Intel (`amd64`), installs to `~/.local/bin/fmkal-agent`, writes `~/Library/LaunchAgents/com.fmkal.agent.plist`, and loads it via `launchctl`.

```bash
# One-line install from GitHub Releases:
curl -fsSL https://github.com/ladoxx/Fmkal-cloud/releases/latest/download/install-macos.sh | bash

# Or run from a local checkout:
bash apps/agent/packaging/macos/install-macos.sh
```

Pair, authorize a folder, and restart the LaunchAgent:

```bash
fmkal-agent pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "My Mac"
fmkal-agent add-folder "$HOME/Documents/FMKAL" --label "Mac Documents"
launchctl kickstart -k "gui/$(id -u)/com.fmkal.agent"
tail -f ~/Library/Logs/fmkal-agent.log
```

---

### Linux (`linux/amd64`)

Detects `x86_64`, installs `~/.local/bin/fmkal-agent`, and configures a hardened `systemd --user` service (`NoNewPrivileges=true`, `PrivateTmp=true`, `Restart=always`).

```bash
# One-line install from GitHub Releases:
curl -fsSL https://github.com/ladoxx/Fmkal-cloud/releases/latest/download/install-linux.sh | bash

# Or run from a local checkout (builds from source if Go is installed):
bash apps/agent/packaging/linux/install-linux.sh
```

Pair, authorize a folder, and start the service:

```bash
fmkal-agent pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "$(hostname)"
fmkal-agent add-folder /mnt/storage/photos --label "Photos"
systemctl --user start fmkal-agent.service
journalctl --user -u fmkal-agent.service -f
```

---

### Raspberry Pi 64-bit (`linux/arm64`)

The same Linux installer automatically detects `aarch64` / `arm64` and installs the `linux/arm64` binary + `systemd --user` unit:

```bash
curl -fsSL https://github.com/ladoxx/Fmkal-cloud/releases/latest/download/install-linux.sh | bash
```

Pair, authorize your USB/NAS mount, and enable lingering so the agent starts automatically on boot without an interactive SSH session:

```bash
fmkal-agent pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "RaspberryPi"
fmkal-agent add-folder /mnt/usb-drive --label "Pi Drive"
systemctl --user start fmkal-agent.service
sudo loginctl enable-linger "$USER"
```

---

### Docker / Optional Server-as-Agent Overlay (Non-Root `1001:1001`)

Attach any Linux/Raspberry Pi Docker host — or the FMKAL server's own disk — as a hardened non-root (`1001:1001`, `read_only: true`, `cap_drop: [ALL]`) container using [`apps/agent/packaging/docker/docker-compose.agent.yml`](packaging/docker/docker-compose.agent.yml):

```bash
# 1. Point to the host directory you want to expose (writable by UID/GID 1001:1001):
export FMKAL_AGENT_DATA_DIR=/mnt/storage

# 2. Pair the container:
docker compose -f apps/agent/packaging/docker/docker-compose.agent.yml \
  run --rm fmkal-agent pair FMKAL-XXXX-XXXX \
  --server https://cloud.fmkal.com --name "Server Disk"

# 3. Locally authorize the mounted /data folder:
docker compose -f apps/agent/packaging/docker/docker-compose.agent.yml \
  run --rm fmkal-agent add-folder /data --label "Server Disk"

# 4. Start in the background:
docker compose -f apps/agent/packaging/docker/docker-compose.agent.yml up -d
```

---

## CLI Reference

```bash
fmkal-agent pair <CODE> --server <URL> [--name "My PC"]
fmkal-agent add-folder <PATH> [--label "Photos"] [--read-only]
fmkal-agent list-folders
fmkal-agent remove-folder <PATH>
fmkal-agent start
fmkal-agent version
```

---

## Cross-Compilation & Testing / Çoklu Platform Derleme

Requires Go 1.22+. Zero external modules need to be downloaded.

```bash
cd apps/agent
go test -race -v ./...
```

Build targets individually or all at once via `Makefile` (`make build-all`):

```bash
# Raspberry Pi (64-bit ARM — linux/arm64)
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-linux-arm64 ./cmd/fmkal-agent

# Linux (linux/amd64)
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-linux-amd64 ./cmd/fmkal-agent

# Windows (windows/amd64)
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-windows-amd64.exe ./cmd/fmkal-agent

# macOS (Apple Silicon darwin/arm64 & Intel darwin/amd64)
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-darwin-arm64 ./cmd/fmkal-agent
CGO_ENABLED=0 GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-darwin-amd64 ./cmd/fmkal-agent
```

### Docker Build

```bash
docker build -t fmkal-agent:2.0.1.0 .
```

---

## Configuration

Default config path: `~/.fmkal-agent/config.json` (permissions `0600`).  
Override with environment variable `FMKAL_AGENT_CONFIG=/path/to/config.json`.

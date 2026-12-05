# FMKAL Cloud v2 — Go Storage Agent (`fmkal-agent`)

**Version:** `2.0.0.2`  
**Zero external dependencies** — 100% pure Go 1.22+ standard library (`CGO_ENABLED=0`).

---

## TR / Özellikler & Güvenlik Mimarisi

`fmkal-agent`, bilgisayarınız, sunucunuz veya Raspberry Pi cihazınızdaki **sadece sizin izin verdiğiniz** klasörleri FMKAL Cloud v2 hesabınıza güvenli biçimde bağlayan hafif depolama ajanıdır.

- **Yerel Öncelikli İzin (Local-First Consent):** Sunucu bir klasörü aktif etse bile, o klasör yerel `~/.fmkal-agent/config.json` dosyasında (`add-folder`) yetkilendirilmediyse ajan **asla** taramaz veya açmaz.
- **Sıkı Klasör İzolasyonu (`fsjail`):** `filepath.Abs` + `filepath.EvalSymlinks` kontrolleri ile `..` dizin çıkışı (path traversal), mutlak yollar, kontrol karakterleri ve dışarıyı gösteren symlink kaçışları (symlink escape) tamamen engellenir.
- **Ed25519 Cihaz Kimliği:** Eşleştirme sırasında cihazda benzersiz bir Ed25519 anahtar çifti üretilir; özel anahtar yalnızca `~/.fmkal-agent/config.json` (`0600`) içinde kalır. WebSocket oturumları `<deviceId>:<nonce>` imzasıyla doğrulanır.
- **Normal Okunabilir Dosyalar:** Diskinizdeki dosyalar olduğu gibi normal dosya formatında tutulur; harici bağımlılık veya CGO gerekmez.

---

## EN / Quick Start

### 1. Pair your device / Cihazı Eşleştir
Generate a pairing code (`FMKAL-XXXX-XXXX`) from the FMKAL Cloud v2 web panel, then run:

```bash
fmkal-agent pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "My PC"
```

### 2. Authorize local folders / Yerel Klasör Yetkilendir

```bash
# Linux / macOS / Raspberry Pi
fmkal-agent add-folder /mnt/storage/photos --label "Photos"

# Windows
fmkal-agent.exe add-folder D:\Photos --label "Photos"
```

Manage authorized folders:

```bash
fmkal-agent list-folders
fmkal-agent remove-folder /mnt/storage/photos
```

### 3. Start the agent / Ajanı Başlat

```bash
fmkal-agent start
```

Check version:

```bash
fmkal-agent version
```

---

## Cross-Compilation / Çoklu Platform Derleme

Requires Go 1.22+. Zero external modules need to be downloaded.

### Run unit tests / Birim Testleri

```bash
cd apps/agent
go test -v ./...
```

### Build for Raspberry Pi (64-bit ARM — `linux/arm64`)

```bash
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-linux-arm64 ./cmd/fmkal-agent
```

### Build for Linux (`linux/amd64`)

```bash
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-linux-amd64 ./cmd/fmkal-agent
```

### Build for Windows (`windows/amd64`)

```bash
# Bash / Zsh
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-windows-amd64.exe ./cmd/fmkal-agent
```

```powershell
# Windows PowerShell
$env:CGO_ENABLED="0"; $env:GOOS="windows"; $env:GOARCH="amd64"
go build -trimpath -ldflags="-s -w" -o dist\fmkal-agent-windows-amd64.exe .\cmd\fmkal-agent
```

### Build for macOS (Apple Silicon `darwin/arm64` & Intel `darwin/amd64`)

```bash
CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-darwin-arm64 ./cmd/fmkal-agent
CGO_ENABLED=0 GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-darwin-amd64 ./cmd/fmkal-agent
```

Or build all targets at once using `Makefile`:

```bash
make build-all
```

### Docker Build

```bash
docker build -t fmkal-agent:2.0.0.2 .
```

---

## Configuration

Default config path: `~/.fmkal-agent/config.json` (permissions `0600`).  
Override with environment variable `FMKAL_AGENT_CONFIG=/path/to/config.json`.

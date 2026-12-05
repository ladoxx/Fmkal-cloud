# FMKAL Cloud v2 (`v2.0.1.0`)

**FMKAL Cloud v2**, bilgisayarlarınızı, ev sunucularınızı, harici disklerinizi ve Raspberry Pi cihazlarınızı tek bir güvenli, dağıtık kişisel buluta dönüştüren **çok cihazlı kişisel bulut platformudur**.

> **Sürüm & Geri Dönüş (Rollback) Notu:** Klasik tek sunuculu **FMKAL Cloud v1** mimarisi `v1` dalında (branch) ve **`v1.0.0.0`** etiketiyle (tag) korunmaktadır. Gerekirse tek komutla geri dönebilirsiniz: `git checkout v1` veya `git checkout v1.0.0.0`.

---

## 1. Mimari: Control Plane vs Data Plane

FMKAL Cloud v2, kontrol katmanını ve dosya depolama katmanını birbirinden tamamen ayırır:

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    Control Plane (cloud.fmkal.com)                      │
│  apps/web (Glassy React) · apps/api (NestJS) · PostgreSQL · Redis       │
│  • Kimlik doğrulama, cihaz eşleştirme, metadata önbelleği               │
│  • Çevrimdışı işlem kuyruğu, klasör senkronizasyon orkestrasyonu        │
│  • Genel cihaz paylaşım linkleri & WebRTC/STUN/TURN sinyalleşme         │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │  P2P STUN/ICE  veya  E2E X25519/AES-256-GCM Relay + Coturn TURN
        ┌───────────────────────┼───────────────────────┐
        ▼                       ▼                       ▼
┌────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│  Windows PC    │     │ Linux / RPi ARM │     │  macOS / Docker │
│  fmkal-agent   │     │   fmkal-agent   │     │   fmkal-agent   │
│  (Go Data Plane)     │ (Go Data Plane) │     │ (Go Data Plane) │
└────────────────┘     └─────────────────┘     └─────────────────┘
```

- **Control Plane (`cloud.fmkal.com`):** NestJS API (`apps/api`), Glassy Web Arayüzü (`apps/web`), PostgreSQL ve Redis bileşenlerinden oluşur. Kullanıcı kimlik doğrulaması, tek kullanımlık cihaz eşleştirme, önbellekli dosya dizini, çevrimdışı işlem kuyruğu, senkronizasyon koordinasyonu ve sinyalleşmeyi yönetir.
- **Data Plane (`apps/agent` — Go Storage Agent):** Harici bağımlılığı olmayan saf Go 1.22+ (`CGO_ENABLED=0`) ajanıdır.
  - **Yerel Öncelikli İzin (Local-First Consent):** Yalnızca yerel `~/.fmkal-agent/config.json` dosyasında `add-folder` ile yetkilendirdiğiniz dizinlere erişir.
  - **Sıkı Klasör İzolasyonu (`fsjail`):** `..` dizin çıkışı (path traversal) ve dışarıyı gösteren symlink kaçışlarını engeller.
  - **Ed25519 Cihaz Kimliği:** Her cihaz eşleştirme sırasında kendi Ed25519 anahtar çiftini üretir; özel anahtar cihazdan asla çıkmaz.
  - **Normal Okunabilir Dosyalar:** Dosyalarınız diskinizde şifrelenmemiş, standart dosya formatında kalır.

---

## 2. Üç Depolama Modu

Her bağlı cihaz, **Cihazlarım (`My Devices`)** panelinden anlık olarak üç moddan birine geçirilebilir:

1. **Device Storage (`DEVICE_ONLY` — Yalnızca Cihaz):** Dosyalar yalnızca o cihazda tutulur. Web panelinden doğrudan cihaza göz atabilir, dosya yükleyebilir, indirebilir, yeniden adlandırabilir ve silebilirsiniz.
2. **Distributed Storage Pool (`DISTRIBUTED` — Dağıtık Depolama Havuzu):** Tüm bağlı cihazlarınızdaki klasörler **Tüm Cihazlar (Birleşik Havuz)** görünümünde tek bir bulut havuzu olarak birleştirilir. Otomatik yerleştirme politikası (en fazla boş alana sahip çevrimiçi yazılabilir cihaz) veya manuel hedef seçimi ile yükleme yapılır.
3. **Folder Sync (`SYNC` — Klasör Senkronizasyonu):** Birden fazla cihazdaki klasörleri senkronizasyon gruplarıyla **Çift Yönlü (`Bidirectional`)**, **Sadece Gönder (`Send Only`)** veya **Sadece Al (`Receive Only`)** olarak eşitler. Çakışma politikaları: **İkisini de Koru (`Keep Both`)** veya **En Yeni Kazansın (`Newest Wins`)**.

---

## 3. Güvenlik, Dayanıklılık ve Aktarım Özellikleri

- **Çevrimdışı İşlem Kuyruğu & Çakışma Koruması (Offline Operations Queue):** Cihaz çevrimdışıyken önbellekteki dosya listesi görüntülenmeye devam eder; yazılabilir klasörlerde oluşturulan `mkdir`, `move/rename` ve `delete` işlemleri güvenle kuyruğa alınır. Cihaz tekrar bağlandığında otomatik uygulanır ve çakışmalar (`targetMissingOnDevice`, `targetModifiedOnDevice`, `destinationAlreadyExists`, `authorizationRevoked`) raporlanır.
- **P2P STUN/ICE + Zero-Knowledge E2E Relay + Coturn TURN:** Doğrudan P2P bağlantı için STUN/ICE keşfi yapılır. NAT arkasındaki cihazlarda **Coturn TURN** (`infra/coturn/turnserver.conf`) ve **Zero-Knowledge X25519 + AES-256-GCM** uçtan uca şifreli (E2E) relay devreye girer — kontrol sunucusu aktarılan dosya içeriğini okuyamaz.
- **Medya Önizleme & Genel Cihaz Paylaşım Linkleri:** Uzak cihazlardaki görsel, video, ses, PDF ve metin dosyaları tarayıcıda doğrudan önizlenebilir. Tek tıkla parola korumalı, süreli (`24 saat` / `7 gün` / `30 gün` / `Süresiz`) ve indirme limitli genel paylaşım linkleri (`/s/device/...`) oluşturulabilir.
- **Glassy UI, 3 Dil & Çift Tema:** Koyu Glassy ve Açık Glassy temaları, yerleşik **Türkçe (`tr`)**, **İngilizce (`en`)** ve **Korece (`ko`)** dil paketleri.
- **Private Vault, Password Vault, 2FA & İzole Demo Sandbox:** AES-256-GCM şifreli özel kasa, Süper Admin Değişiklik Onay Şifresi (Master PIN), 2FA, SMTP şablonları, 5 katmanlı izole Demo Sandbox ve klasik sunucu depolama modülleri (Fotoğraflar, Video Merkezi, Müzik, E-Kitaplar, Belgeler, Üretkenlik, Sohbet) tam uyumlu biçimde dahildir.

---

## 4. Çoklu Platform Go Storage Agent Kurulumu (`apps/agent`)

Web panelinde **Cihazlarım → Yeni Cihaz Bağla** modalını açtığınızda tek kullanımlık eşleştirme kodunuz (`FMKAL-XXXX-XXXX`) ve seçtiğiniz işletim sistemine özel kopyalanabilir kurulum komutları otomatik hazırlanır.

### Windows (`windows/amd64` — PowerShell)

```powershell
# 1. Derle (Go 1.22+, CGO gerektirmez)
cd apps\agent
$env:CGO_ENABLED="0"
go build -trimpath -ldflags="-s -w" -o fmkal-agent.exe .\cmd\fmkal-agent

# 2. Eşleştir
.\fmkal-agent.exe pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "My Windows PC"

# 3. Klasör yetkilendir ve başlat
.\fmkal-agent.exe add-folder D:\FMKAL --label "Storage"
.\fmkal-agent.exe start
```

### macOS (Apple Silicon `darwin/arm64` & Intel `darwin/amd64`)

```bash
# 1. Derle ve kur
cd apps/agent
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /usr/local/bin/fmkal-agent ./cmd/fmkal-agent

# 2. Eşleştir
fmkal-agent pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "My Mac"

# 3. Klasör yetkilendir ve başlat
fmkal-agent add-folder ~/FMKAL --label "Storage" && fmkal-agent start
```

### Linux (`linux/amd64`)

```bash
# 1. Derle ve kur
cd apps/agent
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /usr/local/bin/fmkal-agent ./cmd/fmkal-agent

# 2. Eşleştir
fmkal-agent pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "My Linux Server"

# 3. Klasör yetkilendir ve başlat
fmkal-agent add-folder /mnt/storage --label "Storage" && fmkal-agent start
```

### Raspberry Pi (64-bit ARM — `linux/arm64`)

```bash
# 1. Raspberry Pi üzerinde veya çapraz derleme ile (cross-compile)
cd apps/agent
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o dist/fmkal-agent-linux-arm64 ./cmd/fmkal-agent

# 2. Eşleştir, klasör yetkilendir ve başlat
./fmkal-agent-linux-arm64 pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "Raspberry Pi"
./fmkal-agent-linux-arm64 add-folder /mnt/external-ssd --label "Pi SSD"
./fmkal-agent-linux-arm64 start
```

### Docker (`apps/agent/Dockerfile`)

```bash
# 1. İmajı oluştur
docker build -t fmkal-agent:v2 ./apps/agent

# 2. Eşleştir (kalıcı yapılandırma hacmi ile)
docker run --rm \
  -v fmkal-agent-cfg:/home/fmkal/.fmkal-agent \
  fmkal-agent:v2 pair FMKAL-XXXX-XXXX --server https://cloud.fmkal.com --name "Docker Agent"

# 3. Klasör yetkilendir
docker run --rm \
  -v fmkal-agent-cfg:/home/fmkal/.fmkal-agent \
  -v /mnt/storage:/data \
  fmkal-agent:v2 add-folder /data --label "Storage"

# 4. Arka planda sürekli çalıştır
docker run -d --name fmkal-agent --restart unless-stopped \
  -v fmkal-agent-cfg:/home/fmkal/.fmkal-agent \
  -v /mnt/storage:/data \
  fmkal-agent:v2 start
```

> **İpucu:** Tüm platform ikililerini tek seferde derlemek için `cd apps/agent && make build-all` komutunu kullanabilirsiniz. Ayrıntılar için [`apps/agent/README.md`](./apps/agent/README.md) dosyasına bakın.

---

## 5. Control Plane Sunucu Kurulumu (Ubuntu + Docker Compose)

### Gereksinimler

- Ubuntu 22.04+ (veya Docker Engine destekleyen Linux)
- Docker Engine & Docker Compose v2 (`docker compose version`)
- `openssl` (gizli anahtar üretimi için)
- Opsiyonel harici depolama diski (`/mnt/fmkal-storage`)

### Adım 1: `.env` Dosyasını Hazırlayın

```bash
cp .env.example .env
# Gizli anahtarlar (64 byte) ve veritabanı/Redis parolaları (32 byte):
openssl rand -hex 64
openssl rand -hex 32
```

`.env` içindeki `CHANGE_ME_*` değerlerini güncelleyin (`.env` dosyasını asla Git'e eklemeyin).

### Adım 2: Harici SSD ve `.fmkal-mount` (Mount Guard) İşaretçisi (Opsiyonel)

```bash
sudo mkdir -p /mnt/fmkal-storage
sudo chown -R 1001:1001 /mnt/fmkal-storage
sudo -u '#1001' touch /mnt/fmkal-storage/.fmkal-mount
```

### Adım 3: Tüm Servisleri Başlatın

```bash
docker compose up -d --build
```

> **Alternatif (Tek Komutluk Otomatik Kurulum Betiği):** `chmod +x infra/scripts/install.sh && ./infra/scripts/install.sh`

İlk kurulumda üretilen tek kullanımlık `SETUP_TOKEN` değerini okuyup tarayıcıdan (`https://cloud.fmkal.com` veya `http://localhost:8080`) İlk Kurulum Sihirbazını tamamlayın:

```bash
docker logs fmkal-api | grep -i SETUP_TOKEN
```

### Cloudflare Tunnel & Otomatik PostgreSQL Yedekleme

- **Cloudflare Tunnel Rehberi:** [`infra/scripts/cloudflared-setup.md`](./infra/scripts/cloudflared-setup.md)
- **Coturn TURN Yapılandırması:** [`infra/coturn/turnserver.conf`](./infra/coturn/turnserver.conf)
- **Günlük PostgreSQL Yedekleme Betiği:** [`infra/scripts/backup-postgres.sh`](./infra/scripts/backup-postgres.sh)

---

## 6. Yerel Geliştirme

Gereksinimler: **Node.js >= 20**, **Go >= 1.22** (ajan için), PostgreSQL 16 + Redis 7 (`docker compose up -d postgres redis`).

```bash
# Bağımlılıklar & Prisma
npm install
npm run build:shared
npm run prisma:generate
npm run prisma:migrate

# API & Web geliştirme sunucuları (ayrı terminallerde)
npm run dev:api
npm run dev:web

# Tip kontrolü & üretim derlemesi
npm run typecheck
npm run build

# Go Storage Agent testleri
cd apps/agent && go test -v ./...
```

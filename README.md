# FMKAL Cloud v2 (`v2.0.2.4`)

**FMKAL Cloud v2**, kullanıcıların kendi bilgisayarlarını, ev sunucularını, harici disklerini ve Raspberry Pi cihazlarını tek bir güvenli, dağıtık kişisel buluta dönüştüren **çok cihazlı kişisel bulut platformudur**. Dosyalar sunucu diskine yazılmaz — %100 kullanıcının kendi cihazında kalır.

> **Sürüm & Geri Dönüş (Rollback) Notu:** Klasik tek sunuculu **FMKAL Cloud v1** mimarisi `main` ve `v1` dallarında (`v1.0.0.0` etiketi) korunmaktadır. Gerekirse tek komutla geri dönebilirsiniz: `git checkout v1` veya `git checkout v1.0.0.0`.
> **Coolify / Port Ayrımı:** `v1` varsayılan olarak `:9760`, `v2` ise `:9761` portu ve `fmkalcloud-v2-*` konteyner adlarıyla yan yana çakışmadan çalışır.

---

## 1. Mimari: Control Plane vs Data Plane

FMKAL Cloud v2, kontrol katmanını ve dosya depolama katmanını birbirinden tamamen ayırır:

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    Control Plane (cloud.fmkal.com)                      │
│  apps/web (Glassy React PWA) · apps/api (NestJS) · PostgreSQL · Redis   │
│  • Kimlik doğrulama, cihaz eşleştirme, metadata önbelleği               │
│  • Çevrimdışı işlem kuyruğu, klasör senkronizasyon orkestrasyonu        │
│  • Abonelik planları, Aile paylaşım alanı & Süper Admin kontrol merkezi │
│  • WebDAV akış (stream) köprüsü & WebRTC/STUN/TURN sinyalleşme          │
└───────────┬───────────────────────────┬───────────────────────────┬─────┘
            │                           │                           │
            ▼                           ▼                           ▼
┌───────────────────────┐   ┌───────────────────────┐   ┌───────────────────────┐
│ 1. Tarayıcı Klasörü   │   │ 2. Tailscale + WebDAV │   │ 3. FMKAL Go Agent     │
│ (Kurulumsuz / PWA)    │   │ (Rclone / Funnel)     │   │ (Win/Mac/Linux/RPi)   │
│ File System Access API│   │ HTTPS / Zero-Disk     │   │ P2P + E2E X25519 Relay│
└───────────────────────┘   └───────────────────────┘   └───────────────────────┘
```

- **Control Plane (`cloud.fmkal.com`):** NestJS API (`apps/api`), Glassy Web/PWA Arayüzü (`apps/web`), PostgreSQL 16 ve Redis 7 bileşenlerinden oluşur. Dosya içeriklerini kendi diskine kaydetmez; yalnızca metadata, kullanıcı/plan yetkileri ve şifreli aktarım orkestrasyonunu yönetir.
- **Data Plane (Kullanıcı PC Depolaması):** Kullanıcılar teknik seviyelerine ve güvenlik tercihlerine göre **3 farklı bağlantı yönteminden** dilediklerini seçebilir; dosyalar kendi disklerinde standart, şifrelenmemiş ve her zaman erişilebilir formatta kalır.

---

## 2. Üç Farklı PC Depolama Bağlantı Yöntemi

**Cihazlarım (`My Devices`)** sayfasında her yöntem için adım adım görsel kurulum rehberi (`ConnectionGuidesPanel`) bulunur:

1. **Kurulumsuz Tarayıcı Klasörü + PWA (`Browser Local Folder`):**
   - Hiçbir program kurmadan Chrome / Edge / Brave üzerinden **File System Access API** ile bilgisayardan doğrudan klasör bağlar; klasör tanıtıcılarını (handle) IndexedDB'de saklar ve PWA (`manifest.json`) olarak masaüstüne kurulabilir.
   - HTTP veya desteklenmeyen tarayıcılarda otomatik salt-okunur (`webkitdirectory`) yedek modu ve sistem klasörleri (`C:\`, Masaüstü, İndirilenler) için açıklayıcı güvenlik uyarıları içerir.
2. **Tailscale Funnel + WebDAV / Rclone Bağlayıcısı (`Tailscale + WebDAV`):**
   - Kendi bilgisayarınızda açık kaynaklı **Rclone (`rclone serve webdav`)** + **Tailscale Funnel** çalıştırarak üçüncü parti özel ajan kurmadan uzak klasörlerinizi bağlar.
   - SSRF korumalı (`webdav-connector.service.ts`), AES-256-GCM ile şifreli kimlik bilgisi saklayan ve dosyaları sunucu diskine yazmadan doğrudan akışla (streaming) aktaran köprü kullanır.
3. **FMKAL Go Storage Agent / Docker (`apps/agent`):**
   - Harici bağımlılığı olmayan saf Go 1.22+ (`CGO_ENABLED=0`) ajanıdır.
   - **Yerel Öncelikli İzin (`add-folder`)**, **Sıkı Klasör İzolasyonu (`fsjail`)**, **Ed25519 Cihaz Kimliği** ve **P2P STUN/ICE + Zero-Knowledge X25519/AES-256-GCM E2E Relay + Coturn TURN** desteği sunar.

---

## 3. Üç Depolama Modu

Bağlı cihazlar **Cihazlarım (`My Devices`)** panelinden anlık olarak üç moddan birine geçirilebilir:

1. **Device Storage (`DEVICE_ONLY` — Yalnızca Cihaz):** Dosyalar yalnızca o cihazda tutulur; web panelinden doğrudan göz atma, yükleme, indirme, yeniden adlandırma ve silme yapılır.
2. **Distributed Storage Pool (`DISTRIBUTED` — Dağıtık Depolama Havuzu):** Tüm bağlı cihazlarınızdaki klasörler **Tüm Cihazlar (Birleşik Havuz)** görünümünde birleşir. Otomatik yerleştirme (en fazla boş alana sahip çevrimiçi yazılabilir cihaz) veya manuel hedef seçimi desteklenir.
3. **Folder Sync (`SYNC` — Klasör Senkronizasyonu):** Birden fazla cihazdaki klasörleri **Çift Yönlü (`Bidirectional`)**, **Sadece Gönder (`Send Only`)** veya **Sadece Al (`Receive Only`)** olarak eşitler. Çakışma politikaları: **İkisini de Koru (`Keep Both`)** veya **En Yeni Kazansın (`Newest Wins`)**.

---

## 4. Aylık Abonelik Planları & Aile Paylaşım Alanı

FMKAL Cloud v2, plan bazlı yetkilendirme ve Süper Admin onaylı yükseltme iş akışıyla gelir (**Planlar / `BillingPlansPage`**):

| Plan | Aylık Ücret | Kullanıcı | Cihaz Limiti | Öne Çıkan Özellikler |
| :--- | :---: | :---: | :---: | :--- |
| **Free** | ₩0 | 1 | 2 cihaz | Temel cihaz depolama, tarayıcı klasörü & WebDAV |
| **Plus** | ₩4,900 | 1 | 3 cihaz | Dosya sürüm geçmişi, gelişmiş paylaşım linkleri |
| **Pro ★ (Önerilen)** | ₩9,900 | 1 | 5 cihaz | Otomatik depolama yerleştirme, gelişmiş çakışma yönetimi, öncelikli senkronizasyon |
| **Family** | ₩19,900 | En fazla 5 | Kullanıcı başı 4 (Toplam 20) | Tüm Pro özellikleri + **Onaylı Aile Daveti** ve otomatik **Aile Paylaşım Alanı (Family Shared Space)** |

- **Süper Admin Onaylı Yükseltme & E-posta Bildirimi:** Kullanıcılar doğrudan ücretli plana geçemez; yükseltme talebi (`PlanUpgradeRequest`) oluşturduğunda tüm aktif `SUPER_ADMIN` hesaplarına otomatik HTML e-posta bildirimi gider. Süper Admin panelden onayladığında veya reddettiğinde kullanıcıya sonuç e-postası gönderilir.
- **Rızaya Dayalı Aile Daveti (`FamilyInvite`):** Aile yöneticisi üyeleri zorla ekleyemez; davet gönderir ve üye kabul ettiğinde otomatik olarak paylaşımlı Aile Alanına dahil olur.

---

## 5. Süper Admin Kontrol Merkezi & Güvenlik Sertleştirmeleri

### Süper Admin Paneli (`AdminPanelPage`)
- **Yönetici Özeti (Overview):** MRR (aylık yinelenen gelir), aktif kullanıcı/oturum sayıları, çevrimiçi v2 cihazları, sistem sağlığı, bekleyen plan yükseltme talepleri ve son denetim kayıtları.
- **Canlı Web / API Sürüm Senkronizasyon Rozeti:** Web ve API sürümlerini (`/api/v1/health` + `VERSION`) anlık karşılaştırır; eski önbellek veya uyumsuzluk durumunda uyarır.
- **Zero-Trust Parola Sıfırlama:** Süper Admin kullanıcıların parolasını doğrudan değiştiremez veya geçici parola atayamaz — bunun yerine yalnızca kullanıcının kendi e-posta adresine güvenli tek kullanımlık parola sıfırlama bağlantısı gönderilir (mevcut parola ve oturumlar kullanıcı sıfırlayana kadar bozulmaz).
- **Kullanıcı & Aile Yönetimi:** Arama, Rol/Plan/Durum filtreleri, 2FA sıfırlama, kullanıcı oturumu sonlandırma ve Aile Grupları izleme tablosu.
- **Operasyon & Acil Durum Araçları:** Küresel **Sistem Duyuru Bandı** (`SystemConfig`), **Veritabanı Yedekleme Merkezi** (`runBackupNow` & yedek listesi), **Agent Eşleştirme Acil Durdurma Anahtarı (Kill-Switch)**, RFC-4180 **Denetim Kaydı CSV Dışa Aktarımı** ve tek tıkla **"Diğer Tüm Oturumları Sonlandır"**.

### Güvenlik & Dayanıklılık Mimarisi
- **WebSocket DoS & Backpressure Koruması (`/agent-ws`):** Kimliksiz bağlantı sınırı (global 100 / IP başı 5), 60 msg/sn hız limiti, 5 sn heartbeat, 10 sn snapshot kilidi ve 8 MiB akış geri basıncı.
- **Sıfır RAM Şişmesi & Disk Temizliği:** Cihaz yüklemeleri `Multer diskStorage` + akış tabanlı aktarım ve `finally` temizliği ile çalışır.
- **Go Agent Sertleştirmesi:** 8 eşzamanlı okuma/hash semaforu, yerel/özel ağ dışı adreslerde zorunlu `wss://`, E2E yanıtlarında Ed25519 (`agentEphemeralSig`) imzası.
- **Redis Tabanlı Kasa & Atomik 2FA:** Private Vault kilitlemeleri/iptal edilen JTI'lar Redis'te tutulur; TOTP adımları atomik Redis Lua betiğiyle tek kullanımlık tüketilir.
- **Nginx & Ağ Güvenliği:** `X-Forwarded-For` gerçek IP tespiti, HSTS başlıkları, `/agent-ws` hız/bağlantı sınırları, `/setup/verify-token` 5/dk hız sınırı ve 5 katmanlı izole Demo Sandbox.
- **Çevrimdışı İşlem Kuyruğu & Çakışma Koruması:** Çevrimdışı cihazlarda önbellekli listeleme ve güvenli `mkdir` / `move` / `delete` kuyruklaması.
- **Glassy UI, 3 Dil & Çift Tema:** Koyu/Açık Glassy tema ve yerleşik **Türkçe (`tr`)**, **İngilizce (`en`)**, **Korece (`ko`)** dil desteği.

---

## 6. Çoklu Platform Go Storage Agent Kurulumu (`apps/agent`)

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

## 7. Control Plane Sunucu Kurulumu (Coolify / Docker Compose)

### Gereksinimler

- Ubuntu 22.04+ (veya Docker Engine destekleyen Linux)
- Docker Engine & Docker Compose v2 (`docker compose version`)
- `openssl` (gizli anahtar üretimi için)
- Coolify ile kurulumda Git dalını **`v2`** olarak seçin (varsayılan port: **`9761`**).

### Adım 1: `.env` Dosyasını Hazırlayın

```bash
cp .env.example .env
# Gizli anahtarlar (64 byte) ve veritabanı/Redis parolaları (32 byte):
openssl rand -hex 64
openssl rand -hex 32
```

`.env` içindeki `CHANGE_ME_*` değerlerini güncelleyin (`.env` dosyasını asla Git'e eklemeyin).

### Adım 2: Tüm Servisleri Başlatın

```bash
docker compose up -d --build
```

> **Alternatif (Tek Komutluk Otomatik Kurulum Betiği):** `chmod +x infra/scripts/install.sh && ./infra/scripts/install.sh`

### Adım 3: İlk Kurulum Sihirbazı (Setup Wizard)

İlk açılışta üretilen tek kullanımlık kurulum anahtarını API günlüklerinden okuyup tarayıcıdan (`https://cloud.fmkal.com` veya `http://localhost:9761`) **İlk Kurulum Sihirbazını** tamamlayın:

```bash
docker logs fmkalcloud-v2-api | grep -i "One-time Setup Token"
```

Kurulum sihirbazında depolama modu olarak **Yerel Klasör (`LOCAL_FOLDER`)** (dizini ve `.fmkal-mount` işaretçisini otomatik oluşturur) veya **Harici SSD (`EXTERNAL_SSD`)** seçebilirsiniz.

### Cloudflare Tunnel, Coturn & Yedekleme Rehberleri

- **Cloudflare Tunnel Rehberi:** [`infra/scripts/cloudflared-setup.md`](./infra/scripts/cloudflared-setup.md)
- **Coturn TURN Yapılandırması:** [`infra/coturn/turnserver.conf`](./infra/coturn/turnserver.conf)
- **Günlük PostgreSQL Yedekleme Betiği:** [`infra/scripts/backup-postgres.sh`](./infra/scripts/backup-postgres.sh)

---

## 8. Yerel Geliştirme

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

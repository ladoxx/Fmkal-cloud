# FMKAL Cloud

**FMKAL Cloud**, Ubuntu ev sunucuları ve kendi donanımınız (self-hosted) için sıfırdan tasarlanmış; güvenlik, gizlilik, çoklu ortam ve üretkenlik odaklı kişisel bulut platformudur.

---

## 1. FMKAL Cloud Özeti

Uçtan uca sıkı TypeScript (`apps/api`, `apps/web`, `apps/mobile`, `packages/shared`) mimarisiyle geliştirilen temel özellikler:

- **Glassy Dashboard & Tema Motoru:** CSS değişkenleriyle yönetilen Koyu Glassy ve Açık Glassy temaları, canlı depolama/kota göstergeleri, son dosyalar ve hızlı kısayollar.
- **Esnek Depolama Havuzları (Harici SSD & PC Klasörü + Mount Guard):** Kullanıcı dosyaları (`FMKAL/users/<user>`) harici SSD/disk üzerinde veya doğrudan sunucu PC'nizdeki bir klasörde (ör. `/home/mert/fmkal-cloud`) saklanabilir. Harici disklerde her yazma öncesi `.fmkal-mount` işaretçisi doğrulanır; disk bağlı değilse ana sistem SSD'sine **asla** yazılmaz. Disk yönetimi Süper Admin ayarlarından canlı olarak yönetilebilir.
- **Süper Admin Hiyerarşisi & Değişiklik Onay Şifresi:** Tek giriş ekranı üzerinden çalışır. İlk kurulumla oluşan kalıcı Süper Admin silinemez veya yetkisi düşürülemez; diğer yöneticilerin yapacağı tüm kritik sistem değişiklikleri Argon2 hashli **Değişiklik Onay Şifresi** doğrulaması gerektirir.
- **Kimlik Doğrulama, Şifremi Unuttum & Özelleştirilebilir SMTP HTML Şablonları:** Beni Hatırla, 2FA (TOTP), tek kullanımlık e-posta tabanlı **Şifremi Unuttum / Parola Sıfırlama** akışı ve yalnızca Süper Admin tarafından yönetilen **SMTP HTML Şablon Editörü** (Şifremi Unuttum, Giriş Bildirimi, 2FA Bildirimi ve Hatırlatma e-postalarını canlı önizleme ile siteden düzenleme).
- **5 Katmanlı İzole Demo Sandbox:** `DEMO` rolü ile 2 GB kota sınırı, `noexec,nosuid,nodev` korumalı izole volume (`tmpfs`), Magic Bytes doğrulaması, görsel re-encode (EXIF/payload temizliği), ClamAV taraması ve **her 1 saatte otomatik sıfırlama**.
- **Medya & Dosya Merkezi:** Kişisel Dosyalar, Fotoğraflar, Video Merkezi, Müzik ve E-Kitaplar modülleri ile tek panelden medya oynatma ve arşiv yönetimi.
- **Private Vault & Password Vault:** Kullanıcıya özel ekstra PIN/parola ile türetilen anahtar üzerinden **AES-256-GCM** şifreli dosya kasası (`FMKAL/.vault`) ve yüksek güvenlikli parola kasası.
- **Sahiplik Bazlı Paylaşım (ACL) & Üretkenlik:** Paylaşılan klasörler sahibinin dizininde kalır; yalnızca Kişilerim, Grup üyeleri veya tam `@kullaniciadi`/e-posta eşleşmesi ile `READ/WRITE/EDIT/DELETE` yetkisi verilir. Notlar, Takvim, Görevler, Yer İmleri, Pano, Sohbet ve OnlyOffice entegrasyonu içerir.
- **3 Dil Desteği (i18n):** Tüm arayüz ve bildirimler yerleşik olarak **Türkçe (`tr`)**, **İngilizce (`en`)** ve **Korece (`ko`)** dil paketleriyle çalışır.
- **React Native Mobil Uygulama (`apps/mobile`):** Expo tabanlı iOS/Android istemcisi ile bulut dosyalarına, medyaya ve kasaya mobil erişim.
- **Donanım Bağımsız & Non-Root Docker Mimarisi:** Tüm uygulama konteynerleri `non-root` (`1001:1001`) çalışır ve Coolify / Docker Compose ile tek tıkla kurulabilir. Standart CPU varsayılandır; NVIDIA GPU (NVENC) opsiyoneldir.

---

## 2. Ubuntu + Docker + Harici SSD Hızlı Kurulum

### Gereksinimler

- Ubuntu 22.04+ (veya Docker Engine destekleyen herhangi bir Linux dağıtımı)
- Docker Engine & Docker Compose v2 (`docker compose version`)
- `openssl` (gizli anahtar üretimi için)
- Harici SSD veya ayrı depolama diski (`/mnt/fmkal-storage` önerilir)

### Adım 1: Ortam Değişkenlerini (`.env`) Hazırlayın

Şablon dosyayı kopyalayın:

```bash
cp .env.example .env
```

Gerekli tüm gizli anahtarları (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `SESSION_SECRET`, `APP_ENCRYPTION_KEY`, `ONLYOFFICE_JWT_SECRET`) ve güçlü veritabanı/Redis parolalarını `openssl` ile üretin:

```bash
# Her bir gizli anahtar için ayrı çalıştırın:
openssl rand -hex 64

# PostgreSQL ve Redis parolaları için (32 byte):
openssl rand -hex 32
```

`.env` dosyasını açıp tüm `CHANGE_ME_*` değerlerini ve `FMKAL_EXTERNAL_STORAGE_PATH=/mnt/fmkal-storage` yolunu güncelleyin.

> **Güvenlik Notu:** `.env` dosyasını kesinlikle Git deposuna eklemeyin.

### Adım 2: Harici SSD ve `.fmkal-mount` (Mount Guard) İşaretçisini Hazırlayın

Harici diskinizi `/mnt/fmkal-storage` yoluna bağlayın (kalıcı `fstab` kurulumu için [Cloudflare & Harici SSD Rehberi](./infra/scripts/cloudflared-setup.md) dosyasına bakın), ardından non-root konteyner kullanıcısına (`1001:1001`) yetki verip Mount Guard işaretçisini oluşturun:

```bash
sudo mkdir -p /mnt/fmkal-storage
sudo chown -R 1001:1001 /mnt/fmkal-storage
sudo -u '#1001' touch /mnt/fmkal-storage/.fmkal-mount
```

> **Mount Guard:** `/mnt/fmkal-storage/.fmkal-mount` dosyası bulunamazsa FMKAL API harici diske yazma işlemlerini güvenlik gereği reddeder ve ana sistem diskinin dolmasını engeller.

### Adım 3: Tüm Servisleri Tek Seferde Başlatın

Tek komutla **PostgreSQL + Redis + ClamAV (Antivirüs) + OnlyOffice (Ofis) + API + Web + Nginx** otomatik olarak kurulur ve başlatılır:

```bash
docker compose up -d --build
```

> **Alternatif (Tek Komutluk Otomatik Kurulum Betiği):** Ubuntu sunucuda `.env` anahtarlarını otomatik üretip tüm servisleri tek seferde kurmak için:
> ```bash
> chmod +x infra/scripts/install.sh && ./infra/scripts/install.sh
> ```
> *Not: İlk açılışta ClamAV virüs veritabanını indirmesi ve OnlyOffice'in hazırlanması 1–2 dakika sürebilir; hazır olduğunda Sistem İzleme panelinde ikisi de otomatik **Online** olur.*

Servislerin sağlık durumunu doğrulayın:

```bash
docker compose ps
curl -fsS http://localhost:8080/nginx-health
```

---

## 3. İlk Kurulum Sihirbazı (Setup Token)

FMKAL Cloud, veritabanında henüz hiç kullanıcı yokken ilk açılışta tek kullanımlık bir **`SETUP_TOKEN`** üretir ve konsol çıktısına yazar.

1. API konteyner loglarından tek kullanımlık token'ı okuyun:

   ```bash
   docker logs fmkal-api | grep -i SETUP_TOKEN
   ```

   *(Tüm başlangıç logunu görmek için `docker logs fmkal-api` çalıştırabilirsiniz.)*

2. Tarayıcıdan kurulum adresine gidin:
   - Alan adı ile: `https://cloud.fmkal.com`
   - Yerel ağda test için: `http://localhost:8080`

3. İlk Kurulum Sihirbazında sırasıyla şu adımları tamamlayın:
   - Logdan aldığınız tek kullanımlık **Setup Token** değerini girin.
   - Kalıcı **Süper Admin** hesabını (kullanıcı adı, e-posta, güçlü parola) oluşturun.
   - Diğer yöneticilerin kritik aksiyonları için kullanılacak **Değişiklik Onay Şifresi**'ni belirleyin.
   - **Harici SSD** depolama yolunu (`/mnt/fmkal/main`) ve Mount Guard durumunu doğrulayın.

4. Kurulum tamamlandığında `/setup` rotası **kalıcı olarak kilitlenir** ve tüm kullanıcılar standart tek giriş ekranından oturum açar.

---

## 4. Cloudflare Tunnel & Otomatik PostgreSQL Yedekleme

### Cloudflare Tunnel (`cloud.fmkal.com`)

Ev sunucunuzda router üzerinden port yönlendirme (port forwarding) açmadan `proxy` servisini (`http://localhost:8080`) güvenle `https://cloud.fmkal.com` adresine bağlamak için adım adım kurulum rehberini izleyin:

- Rehber: [`infra/scripts/cloudflared-setup.md`](./infra/scripts/cloudflared-setup.md)

### Otomatik PostgreSQL Yedekleme

Mount Guard korumalı günlük sıkıştırılmış (`pg_dump | gzip -9`) yedekleme betiği, harici SSD bağlıysa yedekleri `/mnt/fmkal-storage/.backups/` dizinine yazar ve 14 günden eski arşivleri otomatik temizler:

- Betik: [`infra/scripts/backup-postgres.sh`](./infra/scripts/backup-postgres.sh)

Çalıştırma izni verip test edin:

```bash
chmod +x infra/scripts/backup-postgres.sh
./infra/scripts/backup-postgres.sh
```

Her gece `03:30`'da otomatik çalışması için `crontab -e` içine ekleyin:

```cron
30 3 * * * /opt/fmkal-cloud/infra/scripts/backup-postgres.sh >> /var/log/fmkal-backup.log 2>&1
```

---

## 5. Yerel Geliştirme

Gereksinim: **Node.js >= 20** ve yerel olarak çalışan PostgreSQL 16 + Redis 7 (yalnızca altyapı için `docker compose up -d postgres redis` kullanılabilir).

### Bağımlılıkları Yükleme ve Prisma Hazırlığı

```bash
npm install
npm run build:shared
npm run prisma:generate
npm run prisma:migrate
```

### API ve Web Geliştirme Sunucuları

Ayrı terminallerde çalıştırın:

```bash
# NestJS API (apps/api)
npm run dev:api

# React / Vite Web (apps/web)
npm run dev:web
```

Tip kontrolü ve üretim derlemesi doğrulaması:

```bash
npm run typecheck
npm run build
```

### Mobil Uygulama (`apps/mobile` — Expo)

```bash
cd apps/mobile
npm install
npx expo start
```

Açılan QR kodu telefonunuzdaki **Expo Go** uygulamasıyla tarayarak veya `a` (Android Emülatör) / `i` (iOS Simülatör) kısayollarıyla mobil istemciyi başlatabilirsiniz.

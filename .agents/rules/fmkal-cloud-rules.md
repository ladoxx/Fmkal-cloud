# FMKAL Cloud — Proje Anayasası ve Katı Kurallar

Bu dosya **FMKAL Cloud** (ve içindeki bağımsız **FMKAL Cinema** modülü) için tüm ajanların ve geliştirme fazlarının uymak zorunda olduğu değişmez kuralları tanımlar.

---

## 1. Güvenlik Kuralları (Sıfır Taviz)

1. **Klasör İzolasyonu & Path Traversal Koruması:**
   - Hiçbir API endpoint'i veya dosya işlemi, kullanıcının yetkili olduğu kök dizinin dışına çıkamaz.
   - Tüm dosya yolları `path.resolve` + kök dizin prefix doğrulamasından ve symlink kontrolünden geçmek zorundadır.
2. **Harici Disk Koruması (Mount Guard):**
   - Dosyalar uygulama/veritabanından ayrı olarak harici SSD/Storage Pool yollarına yazılır (`FMKAL/users/<user>/...`, `FMKAL/cinema/...`).
   - Her yazma işlemi öncesinde hedef diskin gerçekten mount edildiği (marker doğrulaması) kontrol edilir. Disk bağlı değilse ana SSD'ye **asla** yazılmaz; işlem durdurulup hata/uyarı döndürülür.
3. **Sahiplik Bazlı Paylaşım & Gizlilik (ACL):**
   - Paylaşılan klasörler daima **sahibinin klasöründe kalır**; kopyalanmaz/taşınmaz. Diğer kullanıcılara yalnızca yetki (`READ`, `WRITE`, `EDIT`, `DELETE`) tanımlanır.
   - Sistemdeki tüm kullanıcıları listeleyen genel bir paylaşım/arama listesi **asla** sunulmaz. Paylaşım yalnızca **Kişilerim (Contacts)**, aynı **Grup** üyeleri veya birebir tam `@kullaniciadi` / e-posta eşleşmesi ile yapılır.
4. **İlk Kurulum, Tek Giriş & Süper Admin Hiyerarşisi:**
   - Ayrı bir admin giriş ekranı yoktur; herkes tek giriş ekranından girer.
   - Sistem 0 kullanıcı ile ilk kez açıldığında terminal log'una tek kullanımlık **Setup Token** üretir. İlk hesap bu token ile açılır ve kalıcı **Süper Admin** olur; kurulum bitince `/setup` kalıcı olarak kilitlenir.
   - Hiçbir başka Admin, Süper Admin hesabını silemez, donduramaz veya yetkisini düşüremez.
   - Diğer Admin hesaplarının sistem üzerinde yaptığı **her türlü yönetim değişikliği**, Süper Admin tarafından belirlenmiş **Değişiklik Onay Şifresi** (Argon2 hashli) doğrulanmadan uygulanamaz.
   - **SMTP ayarları** yalnızca **Süper Admin** tarafından görülebilir ve düzenlenebilir.
5. **Şifreleme & Gizli Veriler:**
   - Tüm kullanıcı parolaları ve Süper Admin Onay Şifresi **Argon2** ile hashlenir.
   - **Private Vault (Kasa)** dosyaları kullanıcının ekstra PIN/parolasından türetilen anahtarla **AES-256-GCM** şifrelenerek `FMKAL/.vault` altında saklanır.
   - **Password Vault** verileri yüksek güvenlikli şifreleme ile saklanır.
   - Kodda veya repoda asla hardcoded şifre, JWT secret veya API anahtarı tutulmaz (`.env`).
6. **`fmkal.com` İzole Demo Hesabı (5 Katmanlı Sandbox):**
   - Demo hesabı normal giriş ekranından demo bilgileriyle giriş yapar, `DEMO` rolündedir, **2 GB** kotaya sahiptir ve **her 1 saatte otomatik sıfırlanarak** temiz vitrin verilerine döner.
   - Demo dosyaları gerçek kullanıcılar ve Private Vault'tan tamamen ayrı, `noexec,nosuid,nodev` korumalı izole volume'da tutulur.
   - **Magic Bytes** doğrulaması zorunludur; `.exe`, `.sh`, `.bat`, `.js`, `.html`, `.svg`, `.php`, `.apk`, `.msi` vb. çalıştırılabilir/script türleri kesinlikle engellenir.
   - Demo hesabına yüklenen görseller payload/EXIF saldırılarını temizlemek için piksel düzeyinde **yeniden kodlanır (re-encode)**.
   - **ClamAV** antivirüs taraması demo yüklemeleri ve harici File Drop yüklemeleri için aktiftir.
   - Demo hesabında parola/profil değiştirme, Public Link oluşturma, Admin Paneli, FMKAL Cinema İndirme Merkezi ve gerçek kullanıcılara erişim **kesinlikle kapalıdır**.
7. **Kota Kuralları:**
   - Kullanıcı bazlı kota uygulanır (ör. 10 GB, 30 GB, Demo 2 GB); **Süper Admin sınırsızdır** (`quotaBytes = null`).
   - Kota kontrolü yükleme başlamadan önce ve dosya tamamlanırken atomik olarak yapılır.

---

## 2. Mimari & Kod Kalitesi Kuralları

1. **Uçtan Uca Sıkı TypeScript:** Tüm paketlerde (`apps/api`, `apps/web`, `apps/mobile`, `packages/shared`) `strict: true`; gereksiz `any` yasaktır.
2. **Ortak Sözleşme:** Tüm DTO, enum, rol, yetki ve API yanıt tipleri `packages/shared` altında tek kaynaktan paylaşılır.
3. **Modüler Monolit (`apps/api` — NestJS):** Her özellik kendi NestJS modülünde yaşar; modüller arası erişim yalnızca dışa açılan servisler üzerinden yapılır.
4. **Sıfır Sabit Metin (i18n Zorunlu):** Kullanıcıya görünen her metin ilk günden **Türkçe (`tr`)**, **İngilizce (`en`)** ve **Korece (`ko`)** dil dosyalarından gelir. Koda hardcoded UI metni yazılmaz.
5. **Tema Motoru Token Zorunluluğu:** Hiçbir bileşende sabit tema rengi kullanılmaz. Tüm yüzeyler, cam bulanıklığı (`backdrop-blur`), kenarlıklar ve ambient-glow efektleri **Tema Motoru CSS değişkenleri** üzerinden yönetilir (**Koyu Glassy** + **Açık Glassy** + ileride yeni tema eklemeye hazır).
6. **Sahte Buton / Mock Özellik Yasak:** Arayüze eklenen her aksiyon gerçek NestJS API ve PostgreSQL veritabanına bağlı çalışır.
7. **Donanım Bağımsızlığı:** Docker kurulumu standart CPU ile her Linux makinesinde çalışır; NVIDIA GPU (NVENC) yalnızca opsiyonel hızlandırıcıdır.
8. **FMKAL Cinema Bağımsızlığı & Yasallık:** FMKAL Cinema, kişisel Video Center'dan tamamen ayrı bir modüldür. İndirme Merkezi yalnızca izin verilen yasal torrent kaynakları ve yasal doğrudan indirme bağlantıları için tasarlanır.

---

## 3. Ajan Çalışma Disiplini

1. **Klasör Sahipliği (Sıfır Çakışma):**
   - Koordinatör: `packages/shared/**`, `docs/**`, kök yapılandırma
   - `db-architect`: `apps/api/prisma/**`
   - `storage-engineer`: `apps/api/src/modules/storage/**`, `files/**`, `versions/**`, `trash/**`
   - `security-auth-engineer`: `apps/api/src/modules/auth/**`, `security/**`, `users/**`, `admin/**`, `sharing/**`, `vault/**`, `demo/**`
   - `media-cinema-engineer`: `apps/api/src/modules/media/**`, `photos/**`, `video/**`, `cinema/**`, `music/**`, `ebooks/**`
   - `productivity-docs-engineer`: `apps/api/src/modules/documents/**`, `notes/**`, `calendar/**`, `tasks/**`, `bookmarks/**`, `clipboard/**`, `chat/**`
   - `ui-design-system`: `apps/web/src/design-system/**`, `themes/**`, `components/ui/**`
   - `web-frontend-engineer`: `apps/web/src/features/**`, `pages/**`, `layouts/**`, `stores/**`
   - `i18n-localization`: `apps/web/src/locales/**`, `apps/api/src/i18n/**`
   - `devops-infra-engineer`: `infra/**`, `workers/**`, `docker-compose*.yml`, `Dockerfile*`
   - `security-qa-auditor`: Salt okunur denetim + test/build çalıştırma (kaynak kod değiştirmez, raporlar)
   - `mobile-engineer`: `apps/mobile/**`
2. **Faz Geçiş Kapısı:** Her faz sonunda `tsc`, `build`, i18n bütünlüğü ve **Güvenlik & QA Denetçisi** onayı geçmeden bir sonraki faza geçilmez.

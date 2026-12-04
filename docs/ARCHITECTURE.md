# FMKAL Cloud — Mimari ve Tasarım Belgesi

## 1. Platform Özeti
- **Ad:** FMKAL Cloud (ve bağımsız **FMKAL Cinema** modülü)
- **Domain:** `cloud.fmkal.com` (Cloudflare Tunnel ile ev sunucusuna bağlı)
- **Hedef Sunucu:** Ubuntu + Docker (MSI 16 GB RAM / 8 GB VRAM uyumlu; ancak tamamen donanım bağımsız)
- **Diller:** Türkçe (`tr`), İngilizce (`en`), Korece (`ko`)

## 2. Monorepo Yapısı
```text
fmkal-cloud/
├── apps/
│   ├── api/            # NestJS (TypeScript) — Modüler Monolit Backend
│   ├── web/            # React + Vite + TypeScript + Tailwind CSS (Glassy PWA)
│   └── mobile/         # React Native (Expo) — Faz 15
├── packages/
│   └── shared/         # Ortak TypeScript tipleri, DTO'lar, enumlar, kurallar
├── workers/            # FFmpeg medya worker, OCR worker, indirme/temizlik işleri
├── infra/              # Nginx/Caddy, ClamAV, OnlyOffice, yedekleme betikleri
├── docs/               # Mimari ve 15 faz yol haritası
└── docker-compose.yml  # Ana Docker kurulumu (profil destekli)
```

## 3. 4 Çekirdek Backend Motoru
1. **PostgreSQL:** Kullanıcılar, roller, gruplar, kotalar, ACL yetkiler, Kişilerim, dosya/sürüm/çöp kutusu indeksleri, medya/FMKAL Cinema metadata, üretkenlik verileri, Audit Loglar, tam metin arama. *(Otomatik günlük dump harici SSD'ye alınır.)*
2. **Storage Engine:**
   - Uygulama/DB/cache ana SSD'de; tüm kullanıcı dosyaları harici SSD / Storage Pools üzerinde.
   - Normal okunabilir klasör yapısı:
     - `FMKAL/users/<kullanici>/...`
     - `FMKAL/cinema/Movies` & `FMKAL/cinema/Series`
     - `FMKAL/.versions`, `FMKAL/.trash`, `FMKAL/.vault` (AES-256-GCM), `FMKAL/.demo` (`noexec` izole)
   - Mount Guard (disk doğrulama kilidi), kota denetimi, `.zip`, Duplicate Finder, Local Scan, Akıllı Klasör Kuralları.
3. **Media Engine:**
   - Redis + BullMQ kuyruğu.
   - Thumbnail, EXIF/GPS, ID3, Direct Play + FFmpeg HLS (1080p/4K, CPU veya opsiyonel NVIDIA NVENC), altyazı/ses dili, FMKAL Cinema yasal indirme kuyruğu.
4. **Security Engine:**
   - İlk Kurulum Sihirbazı (terminal Setup Token → Süper Admin + Onay Şifresi + Harici SSD).
   - Argon2, JWT/Refresh + aktif cihaz oturumları, 2FA (TOTP), Süper Admin Değişiklik Onay Şifresi, SMTP gizliliği (sadece Süper Admin).
   - Private Vault (AES-256-GCM), Password Vault, İzole Demo Sandbox (`noexec` + Magic Bytes + image re-encoding + ClamAV + saatlik reset).

## 4. Görsel Tasarım Sistemi
- **Glassy Dashboard:** Yüzen sıvı-cam sol dock (`Ctrl+B`, altta dairesel kota halkası & çevrimiçi avatar), üst cam arama (`Ctrl+K`) + sekme barı, üstten yumuşak renkli ışık yayan (ambient-glow) koyu cam analiz kartları.
- **Cyber-Glass Güvenlik Modalları:** Pahlı köşeli (chamfered) cam kartlar + köşe ışık üçgenleri; doğrulamada elektrik mavisi, onaylandığında zümrüt yeşili geçiş (2FA, Süper Admin Onay Şifresi, Private Vault PIN, Password Vault).
- **Tema Motoru:** Koyu Glassy + Açık Glassy + ileride yeni tema eklenebilir token mimarisi.
- **Kişiselleştirme:** Sürükle-bırak Dashboard widget'ları + Renkli klasörler.
- **FMKAL Cinema:** Tam ekran sinematik koyu mod.

## 5. 12 Uzman Ajan Kadrosu
1. **Baş Mimar & Koordinatör** (Ana ajan)
2. `db-architect` — Veritabanı & Şema Ajanı
3. `storage-engineer` — Storage Engine Ajanı
4. `security-auth-engineer` — Security, Auth & Admin Ajanı
5. `media-cinema-engineer` — Medya & FMKAL Cinema Ajanı
6. `productivity-docs-engineer` — Üretkenlik, Belge & Sohbet Ajanı
7. `ui-design-system` — UI/UX & Tasarım Sistemi Ajanı
8. `web-frontend-engineer` — Web Frontend Ajanı
9. `i18n-localization` — i18n & Yerelleştirme Ajanı (TR/EN/KO)
10. `devops-infra-engineer` — DevOps, Docker & Sistem Ajanı
11. `security-qa-auditor` — Güvenlik & QA Denetçi Ajanı (Red Team)
12. `mobile-engineer` — Mobil Uygulama Ajanı (React Native / Expo)

# FMKAL Cloud — Ubuntu Ev Sunucusu: Harici SSD Mount & Cloudflare Tunnel Rehberi

Bu rehber, **Ubuntu + Docker** üzerinde çalışan FMKAL Cloud `proxy` servisini (`http://localhost:8080`) **`cloud.fmkal.com`** alan adına Cloudflare Tunnel (`cloudflared`) ile güvenli şekilde bağlama ve harici SSD için `fstab` + **Mount Guard** kurulumunu özetler.

---

## 1. Harici SSD `fstab` Mount ve Mount Guard Doğrulaması

Harici SSD'nin her yeniden başlatmada aynı yola bağlanması ve disk bağlı değilken ana SSD'ye yazılmasının engellenmesi için:

### 1.1. Disk UUID'sini Öğrenin

```bash
lsblk -f
```

Harici SSD bölümünün `UUID` ve dosya sistemi türünü (ör. `ext4`) not edin.

### 1.2. Mount Noktasını Oluşturun ve `/etc/fstab` Ekleyin

```bash
sudo mkdir -p /mnt/fmkal-storage
```

`/etc/fstab` dosyasına şu satırı ekleyin (`<UUID>` alanını kendi diskinizle değiştirin):

```fstab
UUID=<UUID> /mnt/fmkal-storage ext4 defaults,noatime,nofail,x-systemd.device-timeout=15 0 2
```

> `nofail` sayesinde harici SSD çıkarıldığında Ubuntu açılışı kilitlenmez; FMKAL Cloud **Mount Guard** ise `.fmkal-mount` işaretçisini göremediği için ana diske yazmayı otomatik engeller.

### 1.3. Mount Edin, İzinleri ve `.fmkal-mount` İşaretçisini Oluşturun

```bash
sudo mount -a
mountpoint -q /mnt/fmkal-storage && echo "Harici SSD basariyla baglandi"

# FMKAL Cloud non-root konteyner kullanıcısı (UID/GID 1001) sahipliği
sudo chown -R 1001:1001 /mnt/fmkal-storage

# Mount Guard işaretçi dosyası
sudo -u '#1001' touch /mnt/fmkal-storage/.fmkal-mount
ls -la /mnt/fmkal-storage/.fmkal-mount
```

`.env` dosyanızda `FMKAL_EXTERNAL_STORAGE_PATH=/mnt/fmkal-storage` değerinin tanımlı olduğundan emin olun.

---

## 2. Cloudflare Tunnel (`cloudflared`) Kurulumu (`cloud.fmkal.com`)

Port yönlendirme (port forwarding) açmadan `cloud.fmkal.com` trafiğini yerel `proxy` konteynerine (`http://localhost:8080`) aktarın.

### 2.1. `cloudflared` Kurulumu (Ubuntu)

```bash
sudo mkdir -p --mode=0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install -y cloudflared
```

### 2.2. Cloudflare Hesabına Giriş ve Tünel Oluşturma

```bash
cloudflared tunnel login
cloudflared tunnel create fmkal-cloud
cloudflared tunnel route dns fmkal-cloud cloud.fmkal.com
```

Çıktıdaki `<TUNNEL_ID>` değerini not edin (kimlik dosyası: `~/.cloudflared/<TUNNEL_ID>.json`).

### 2.3. Tünel Yapılandırması (`/etc/cloudflared/config.yml`)

```bash
sudo mkdir -p /etc/cloudflared
sudo cp ~/.cloudflared/<TUNNEL_ID>.json /etc/cloudflared/<TUNNEL_ID>.json
sudo chmod 600 /etc/cloudflared/<TUNNEL_ID>.json
```

`/etc/cloudflared/config.yml` dosyasını oluşturun:

```yaml
tunnel: <TUNNEL_ID>
credentials-file: /etc/cloudflared/<TUNNEL_ID>.json

ingress:
  - hostname: cloud.fmkal.com
    service: http://localhost:8080
    originRequest:
      noTLSVerify: false
      connectTimeout: 30s
      keepAliveTimeout: 90s
  - service: http_status:404
```

### 2.4. Systemd Servisi Olarak Etkinleştirme

```bash
sudo cloudflared service install
sudo systemctl enable --now cloudflared
sudo systemctl status cloudflared --no-pager
```

### 2.5. Bağlantı Doğrulama

```bash
# Yerel proxy sağlık kontrolü
curl -fsS http://localhost:8080/nginx-health

# Dış alan adı sağlık kontrolü
curl -fsS https://cloud.fmkal.com/nginx-health
```

---

## 3. Otomatik PostgreSQL Yedekleme (Cron)

`infra/scripts/backup-postgres.sh` betiğini günlük çalışacak şekilde zamanlayın:

```bash
chmod +x /opt/fmkal-cloud/infra/scripts/backup-postgres.sh
sudo crontab -e
```

Örnek satır (her gece `03:30` UTC/yerel):

```cron
30 3 * * * /opt/fmkal-cloud/infra/scripts/backup-postgres.sh >> /var/log/fmkal-backup.log 2>&1
```

Yedekler yalnızca `/mnt/fmkal-storage/.fmkal-mount` mevcutsa `/mnt/fmkal-storage/.backups/` içine `.sql.gz` olarak yazılır ve 14 günden eski dosyalar otomatik temizlenir.

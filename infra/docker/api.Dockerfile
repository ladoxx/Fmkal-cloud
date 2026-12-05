# ==============================================================================
# FMKAL Cloud — API (NestJS) Multi-Stage Dockerfile (Node 22 Debian Slim, Non-Root)
# ==============================================================================

# --- Stage 1: Bağımlılıklar & Derleme ---
FROM node:22-bookworm-slim AS builder

WORKDIR /app

# Prisma (openssl) ve yerel modül derlemesi için gerekli araçlar
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# Kök ve workspace package.json dosyaları (Windows package-lock.json kopyalanmaz;
# Linux glibc prebuilt binary'ler — sharp, argon2, prisma — temiz kurulur)
COPY package.json tsconfig.base.json VERSION ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY apps/mobile/package.json ./apps/mobile/

RUN npm install --no-audit --no-fund --workspace=@fmkal/shared --workspace=@fmkal/api

# Kaynak kodları kopyala
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

# Ortak paket derleme, Prisma client üretimi ve API derlemesi
RUN npm run build:shared
RUN if [ -f apps/api/prisma/schema.prisma ]; then npm run prisma:generate; fi
RUN npm run build:api

# Üretim dışı bağımlılıkları temizle
RUN npm prune --omit=dev

# --- Stage 2: Üretim Çalışma Ortamı (Non-Root) ---
FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000

# Prisma (openssl), medya işleme (ffmpeg), yedekleme (pg_dump), healthcheck (wget) ve sinyal yönetimi (dumb-init)
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates dumb-init ffmpeg postgresql-client wget \
    && rm -rf /var/lib/apt/lists/*

# Non-root kullanıcı ve izole mount noktaları
RUN groupadd -g 1001 -r fmkal \
    && useradd -r -u 1001 -g fmkal -M -s /usr/sbin/nologin fmkal \
    && mkdir -p /mnt/fmkal/main /mnt/fmkal/demo \
    && chown -R fmkal:fmkal /app /mnt/fmkal

# Derlenmiş çıktı ve üretim bağımlılıklarını kopyala
COPY --from=builder --chown=fmkal:fmkal /app/package.json ./package.json
COPY --from=builder --chown=fmkal:fmkal /app/VERSION ./VERSION
COPY --from=builder --chown=fmkal:fmkal /app/node_modules ./node_modules
COPY --from=builder --chown=fmkal:fmkal /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=fmkal:fmkal /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=fmkal:fmkal /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=fmkal:fmkal /app/apps/api/dist ./apps/api/dist
COPY --from=builder --chown=fmkal:fmkal /app/apps/api/prisma ./apps/api/prisma
COPY --chown=fmkal:fmkal infra/docker/api-entrypoint.sh ./api-entrypoint.sh
RUN sed -i 's/\r$//' ./api-entrypoint.sh && chmod +x ./api-entrypoint.sh

USER fmkal

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget -qO- http://127.0.0.1:4000/api/v1/health >/dev/null 2>&1 || exit 1

ENTRYPOINT ["dumb-init", "--"]
CMD ["./api-entrypoint.sh"]

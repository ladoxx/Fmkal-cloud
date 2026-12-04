# ==============================================================================
# FMKAL Cloud — API (NestJS) Multi-Stage Dockerfile (Node 22 Alpine, Non-Root)
# ==============================================================================

# --- Stage 1: Bağımlılıklar & Derleme ---
FROM node:22-alpine AS builder

WORKDIR /app

# Prisma (openssl) ve Argon2 / yerel modül derlemesi için derleme araçları
RUN apk add --no-cache openssl python3 make g++

# Kök workspace yapılandırmaları
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/

# Workspace bağımlılıklarını yükle
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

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
FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000

# Prisma çalışma zamanı (openssl) ve temiz sinyal yönetimi (dumb-init)
RUN apk add --no-cache openssl dumb-init

# Non-root kullanıcı ve izole mount noktaları
RUN addgroup -g 1001 -S fmkal \
    && adduser -S -D -H -u 1001 -G fmkal fmkal \
    && mkdir -p /mnt/fmkal/main /mnt/fmkal/demo \
    && chown -R fmkal:fmkal /app /mnt/fmkal

# Derlenmiş çıktı ve üretim bağımlılıklarını kopyala
COPY --from=builder --chown=fmkal:fmkal /app/package.json ./package.json
COPY --from=builder --chown=fmkal:fmkal /app/node_modules ./node_modules
COPY --from=builder --chown=fmkal:fmkal /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=fmkal:fmkal /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=fmkal:fmkal /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=fmkal:fmkal /app/apps/api/dist ./apps/api/dist
COPY --from=builder --chown=fmkal:fmkal /app/apps/api/prisma ./apps/api/prisma

USER fmkal

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget -qO- http://127.0.0.1:4000/api/v1/health >/dev/null 2>&1 || exit 1

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "apps/api/dist/main.js"]

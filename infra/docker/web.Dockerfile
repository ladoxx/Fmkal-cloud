# ==============================================================================
# FMKAL Cloud — Web SPA Multi-Stage Dockerfile (Node 22 Alpine + Non-Root Nginx)
# ==============================================================================

# --- Stage 1: Derleme ---
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY apps/mobile/package.json ./apps/mobile/

RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

RUN npm run build:shared && npm run build:web

# --- Stage 2: Statik Nginx Sunucusu (Non-Root) ---
FROM nginx:1.27-alpine AS runner

# Non-root kullanıcı oluştur ve gerekli dizin izinlerini ayarla
RUN addgroup -g 1001 -S fmkal \
    && adduser -S -D -H -u 1001 -G fmkal fmkal \
    && rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/* \
    && chown -R fmkal:fmkal /usr/share/nginx/html /var/cache/nginx /var/log/nginx

COPY --chown=fmkal:fmkal infra/nginx/web.conf /etc/nginx/nginx.conf
COPY --from=builder --chown=fmkal:fmkal /app/apps/web/dist /usr/share/nginx/html

USER fmkal

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null 2>&1 || exit 1

CMD ["nginx", "-g", "daemon off;"]

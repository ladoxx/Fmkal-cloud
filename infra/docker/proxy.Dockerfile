# ==============================================================================
# FMKAL Cloud — Reverse Proxy (Nginx 1.27, Non-Root, Coolify-Compatible)
# ==============================================================================
FROM nginx:1.27-alpine

COPY infra/nginx/nginx.conf /etc/nginx/nginx.conf

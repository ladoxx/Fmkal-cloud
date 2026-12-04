#!/bin/sh
set -e

# Ensure isolated Demo Sandbox tmpfs mount marker exists on every container start
if [ -d /mnt/fmkal/demo ] && [ ! -f /mnt/fmkal/demo/.fmkal-mount ]; then
  touch /mnt/fmkal/demo/.fmkal-mount
fi

# Auto-initialize main storage marker for Docker named volume / Coolify deployments.
# Set FMKAL_AUTO_INIT_MOUNT=false when using a removable external SSD to strictly enforce Mount Guard.
if [ "${FMKAL_AUTO_INIT_MOUNT:-true}" = "true" ] && [ -d /mnt/fmkal/main ] && [ ! -f /mnt/fmkal/main/.fmkal-mount ]; then
  touch /mnt/fmkal/main/.fmkal-mount
fi

echo "[fmkal-api] Syncing Prisma database schema..."
./node_modules/.bin/prisma db push --skip-generate --schema=apps/api/prisma/schema.prisma

echo "[fmkal-api] Starting NestJS API..."
exec node apps/api/dist/main.js

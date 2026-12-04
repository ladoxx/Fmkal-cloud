#!/bin/sh
set -e

# Ensure isolated Demo Sandbox tmpfs mount marker exists on every container start
if [ -d /mnt/fmkal/demo ] && [ ! -f /mnt/fmkal/demo/.fmkal-mount ]; then
  touch /mnt/fmkal/demo/.fmkal-mount
fi

# Auto-initialize main & local PC storage markers when FMKAL_AUTO_INIT_MOUNT=true
# Set FMKAL_AUTO_INIT_MOUNT=false when using a removable external SSD to strictly enforce Mount Guard.
if [ "${FMKAL_AUTO_INIT_MOUNT:-true}" = "true" ]; then
  if [ -d /mnt/fmkal/main ] && [ ! -f /mnt/fmkal/main/.fmkal-mount ]; then
    touch /mnt/fmkal/main/.fmkal-mount 2>/dev/null || true
  fi
  if [ -d /home/mert/fmkal-cloud ] && [ ! -f /home/mert/fmkal-cloud/.fmkal-mount ]; then
    touch /home/mert/fmkal-cloud/.fmkal-mount 2>/dev/null || true
  fi
fi

echo "[fmkal-api] Syncing Prisma database schema..."
./node_modules/.bin/prisma db push --skip-generate --schema=apps/api/prisma/schema.prisma

echo "[fmkal-api] Starting NestJS API..."
exec node apps/api/dist/main.js

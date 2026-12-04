#!/bin/sh
set -e

echo "[fmkal-api] Syncing Prisma database schema..."
./node_modules/.bin/prisma db push --skip-generate --schema=apps/api/prisma/schema.prisma

echo "[fmkal-api] Starting NestJS API..."
exec node apps/api/dist/main.js

#!/usr/bin/env bash
# Build marketing SEO pages + chat app + admin for production hosting.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/deploy/output"
CHAT_BASE="${VITE_BASE_PATH:-/chat}"

echo "==> Cleaning ${OUT}"
rm -rf "${OUT}"
mkdir -p "${OUT}/www" "${OUT}/admin"

echo "==> SEO / blog static pages → ${OUT}/www"
rsync -a --delete "${ROOT}/seo/site/" "${OUT}/www/"

echo "==> Frontend (chat app) base=${CHAT_BASE}"
(
  cd "${ROOT}/frontend"
  npm ci
  VITE_BASE_PATH="${CHAT_BASE}" npm run build
  mkdir -p "${OUT}/www$(echo "${CHAT_BASE}" | sed 's#/$##')"
  rsync -a dist/ "${OUT}/www$(echo "${CHAT_BASE}" | sed 's#/$##')/"
)

ADMIN_BASE="${VITE_ADMIN_BASE_PATH:-/}"
echo "==> Admin panel base=${ADMIN_BASE}"
(
  cd "${ROOT}/admin"
  npm ci
  VITE_ADMIN_BASE_PATH="${ADMIN_BASE}" npm run build
  rsync -a dist/ "${OUT}/admin/"
)

echo "==> Done."
echo "Upload ${OUT}/www to the marketing domain (rizzroulette.chat)."
echo "Upload ${OUT}/admin to the admin subdomain (e.g. admin.rizzroulette.chat)."
echo "See deploy/HOSTING.md for Nginx + DNS."
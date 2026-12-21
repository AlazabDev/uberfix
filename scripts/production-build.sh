#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_DIR"

printf '\n== UberFix reproducible production build ==\n'
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) { console.error("Node.js >= 24 required"); process.exit(1) }'
command -v npm >/dev/null
npm ci
npm audit --audit-level=critical --omit=dev
npm run check
npm run test:unit
npm run build
printf '\nBuild artifacts: dist/ (no deployment was performed).\n'

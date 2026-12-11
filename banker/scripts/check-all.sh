#!/usr/bin/env bash
# Полная проверка: типы → сборка → все тесты (движок, база, API, браузер). Нужен PostgreSQL: scripts/test-db.sh start.
set -euo pipefail
cd "$(dirname "$0")/.."
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-$(scripts/test-db.sh start)}"
npx tsc --noEmit
npx next build >/dev/null
npx vitest run "$@"

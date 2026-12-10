#!/usr/bin/env bash
# Recreate a local test database from migrations + seed.
#   TEST_DATABASE_URL  admin connection to the target server (default local PG on 54322)
#   DB_NAME            database to (re)create (default mimii_test)
#   SHIM=1             apply supabase/tests/supabase_shim.sql (plain Postgres only, NOT Supabase)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ADMIN_URL="${TEST_DATABASE_ADMIN_URL:-postgresql://postgres@127.0.0.1:54322/postgres}"
DB_NAME="${DB_NAME:-mimii_test}"
SHIM="${SHIM:-1}"
DB_URL="${ADMIN_URL%/*}/${DB_NAME}"

psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -qc "drop database if exists ${DB_NAME} with (force)" -c "create database ${DB_NAME}"
if [[ "$SHIM" == "1" ]]; then
  psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/supabase/tests/supabase_shim.sql"
fi
for f in "$ROOT"/supabase/migrations/*.sql; do
  psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$f"
done
psql "$DB_URL" -v ON_ERROR_STOP=1 -q -f "$ROOT/supabase/seed.sql"
echo "reset ok: $DB_URL"

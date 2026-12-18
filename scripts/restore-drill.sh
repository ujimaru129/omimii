#!/usr/bin/env bash
# Backup / restore drill (release gate「バックアップ復元」, docs/runbook.md, ADR-0014).
#
# Dumps SOURCE_URL with pg_dump (custom format), restores it into a NEW database on TARGET_ADMIN_URL,
# then proves the copy is usable: same row counts and content checksums for the money tables, the
# purchase / refund functions still exist, and client roles still have no access.
#
#   SOURCE_URL         database to back up (read-only use; e.g. a staging database, never prod from a laptop)
#   TARGET_ADMIN_URL   admin connection to the server to restore on (default: local PG 54322)
#   TARGET_DB          name of the scratch database to create (must start with "restore_drill_")
#   KEEP=1             keep the restored database and dump file afterwards
#
# Real backups on Supabase are taken by Supabase (daily / PITR). This drill is how we check that
# such a backup restores into a working database; run it against a restored copy, not production.
set -euo pipefail
SOURCE_URL="${SOURCE_URL:?set SOURCE_URL}"
TARGET_ADMIN_URL="${TARGET_ADMIN_URL:-postgresql://postgres@127.0.0.1:54322/postgres}"
TARGET_DB="${TARGET_DB:-restore_drill_$(date +%Y%m%d%H%M%S)}"
KEEP="${KEEP:-0}"
if [[ ! "$TARGET_DB" =~ ^restore_drill_[a-z0-9_]+$ ]]; then
  echo "TARGET_DB must look like restore_drill_<suffix> (refusing to touch $TARGET_DB)" >&2
  exit 2
fi
TARGET_URL="${TARGET_ADMIN_URL%/*}/${TARGET_DB}"
DUMP_DIR="$(mktemp -d)"
DUMP="${DUMP_DIR}/drill.dump"
# Removed however the drill ends (a failed restore or check included), unless KEEP=1: a copy of the
# source database must not be left behind on the drill machine.
cleanup() {
  if [[ "$KEEP" != "1" ]]; then
    psql "$TARGET_ADMIN_URL" -qc "drop database if exists ${TARGET_DB} with (force)" >/dev/null 2>&1 || true
    rm -rf "$DUMP_DIR"
  fi
}
trap cleanup EXIT

now_ms() { date +%s%3N; }
t0=$(now_ms)
pg_dump --format=custom --no-owner --file="$DUMP" "$SOURCE_URL"
t1=$(now_ms)
psql "$TARGET_ADMIN_URL" -v ON_ERROR_STOP=1 -qc "create database ${TARGET_DB}"
# --no-owner: the restoring role owns the objects; ACLs (revokes) are kept, roles must exist on the target.
pg_restore --no-owner --exit-on-error --dbname="$TARGET_URL" "$DUMP"
t2=$(now_ms)

# Content fingerprint of the tables that matter for money and access. Ordered, so equal = identical.
FINGERPRINT_SQL="
select 'orders' as t, count(*) as n, md5(coalesce(string_agg(id::text || state || coalesce(amount_minor::text,'') || coalesce(refunded_at::text,''), ',' order by id), '')) as h from public.orders
union all select 'purchase_grants', count(*), md5(coalesce(string_agg(order_id::text || track_id::text || coalesce(revoked_at::text,''), ',' order by order_id, track_id), '')) from public.purchase_grants
union all select 'billing_events', count(*), md5(coalesce(string_agg(provider || event_id || status, ',' order by provider, event_id), '')) from public.billing_events
union all select 'products', count(*), md5(coalesce(string_agg(id::text || status || version::text, ',' order by id), '')) from public.products
union all select 'royalty_entries', count(*), md5(coalesce(string_agg(order_id::text || kind || royalty_e4::text, ',' order by order_id, kind), '')) from public.royalty_entries
union all select 'audit_logs', count(*), md5(coalesce(string_agg(id::text || action, ',' order by id), '')) from public.audit_logs
order by 1"
src=$(psql -At "$SOURCE_URL" -c "$FINGERPRINT_SQL")
dst=$(psql -At "$TARGET_URL" -c "$FINGERPRINT_SQL")

checks=$(psql -At "$TARGET_URL" -v ON_ERROR_STOP=1 -c "
select
  (select count(*) from pg_proc where proname in ('apply_verified_purchase','apply_refund','record_analytics','royalty_live_events')) as functions,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not (c.relrowsecurity and c.relforcerowsecurity)) as tables_without_rls,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace, pg_roles r
     where n.nspname = 'public' and c.relkind = 'r' and r.rolname in ('anon','authenticated')
       and has_table_privilege(r.rolname, c.oid, 'SELECT')) as client_selects")
IFS='|' read -r functions no_rls client_selects <<<"$checks"

status=ok
[[ "$src" == "$dst" ]] || status=MISMATCH
[[ "$functions" -ge 4 ]] || status=MISSING_FUNCTIONS
[[ "$no_rls" == "0" ]] || status=RLS_LOST
[[ "$client_selects" == "0" ]] || status=GRANTS_WIDENED

echo "restore drill: $status"
echo "  dump:     $(( (t1 - t0) )) ms, $(du -h "$DUMP" | cut -f1)"
echo "  restore:  $(( (t2 - t1) )) ms into ${TARGET_DB}"
echo "  tables (rows / fingerprint, source = restored):"
paste -d' ' <(echo "$src") <(echo "$dst") | awk -F'[| ]' '{ printf "    %-16s %8s  %s\n", $1, $2, ($3 == $6 ? "same" : "DIFFERENT") }'
echo "  functions present: $functions, tables without forced RLS: $no_rls, client SELECT grants: $client_selects"

[[ "$status" == "ok" ]]

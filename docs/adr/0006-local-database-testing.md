# ADR-0006 ローカル DB テスト方法

- 状態: 採用（暫定）

## 背景
CLAUDE.md は「Supabase local で実行」を求めるが、本作業環境では Docker デーモンが起動しておらず Supabase CLI のローカルスタックを起動できなかった。

## 決定
- 素の PostgreSQL 16 に `supabase/tests/supabase_shim.sql`（anon / authenticated / service_role ロール、`auth.users`、`auth.uid()`）を適用し、その上で migrations と seed を実行して結合テストを行う（`scripts/db-reset.sh`、CI も同じ）。
- shim は **テスト専用**。Supabase プロジェクトには適用しない。

## 結果・残課題
- 未検証：Supabase 実環境の既定 GRANT、`service_role` 実体、Supavisor 経由の接続、`auth.users` 削除時の FK 動作、JWKS（非対称鍵）実トークン。
- 運営者または Docker が使える環境で `supabase start` → `supabase db reset` → `pnpm test:integration`（`IT_DATABASE_URL` を Supabase local に向ける。shim 不要：`SHIM=0`）を実行して記録すること。

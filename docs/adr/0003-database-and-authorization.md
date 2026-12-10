# ADR-0003 スキーマレビューと DB 認可

- 状態: 採用（2026-12-10）
- 対象: `docs/spec/schema.sql`（キット草案）→ `supabase/migrations/*`

## 草案からの主な変更
| 区分 | 変更 | 理由 |
|---|---|---|
| 制約 | `staff_roles.role` NOT NULL、slug 形式、preview は 30–90 秒、master/delivery は private バケットのみ、qc_passed は state=ready 必須 | 不正データ防止。フル音源を public に置かない |
| 構成固定 | `products.composition_frozen_at`（解除不可）、SKU 作成で凍結、SKU 削除禁止・識別子変更禁止、注文済み商品の構成変更禁止 | 草案は SKU 削除で凍結解除できた（open-questions A2） |
| スナップショット | `order_items` を注文作成/確定時に保存し、grant はここから作る | 「構成スナップショット固定」 |
| 注文 | `sku_id`、`idempotency_key`（user 単位 unique）、`provider_session_id`、`needs_review`、`paid_at/refunded_at` | 冪等・照合・サポート |
| 保持 | orders / order_items / purchase_grants は DELETE 禁止トリガー。ユーザー削除時は `user_id` を NULL（匿名化） | 会計保存（ADR-0008） |
| inbox | `billing_events` に event_type / event_at / locked_at / last_error / order_id、キュー index | 再試行・可視化 |
| 監査 | `audit_logs` は UPDATE/DELETE 禁止、`outcome`（ok/denied/error） | 改ざん防止。拒否も記録（T22） |
| 新規 | `device_licenses`、`media_jobs`、`product_approvals`、`account_deletions` | DL、変換ジョブ、二者承認、退会 |
| 契約 | `ai_training_prohibited`（true 固定 CHECK）、`image_approved`、`artwork_approved` | 公開ゲート条件 |

## 競合制御
- 取引単位：`pg_advisory_xact_lock(hash(provider, env, tx))` ＋ `unique(provider, environment, external_tx_id)`。
- Web 購入：`pg_advisory_xact_lock(hash(user, product))` で同一商品の未完了注文を1件に収束（テスト：6並列→1注文）。
- 公開：`products.version` による楽観ロック（`expectedVersion`）。
- inbox / ジョブ：`FOR UPDATE SKIP LOCKED` ＋リース期限。

## 認可
- クライアントロールは全拒否。API は service_role 相当で接続し、ユーザー ID は JWT からのみ決定。
- スタッフ操作は API で `staff_has_role` ＋ MFA（`aal2`）を確認し、DB 関数でも `assert_staff` で二重に確認。拒否は監査ログへ。
- ロール：admin（全権・契約・再生停止）、editor（作品編集・承認・公開・販売停止）、finance / support は Phase1 で API を追加。

## 未検証
- 実 Supabase プロジェクトでの適用（ADR-0006）。Supabase の既定 GRANT と `service_role` の BYPASSRLS は shim で模擬。

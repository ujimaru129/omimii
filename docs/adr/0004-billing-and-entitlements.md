# ADR-0004 課金・購入権利

- 状態: 採用（2026-12-10）。**RevenueCat の外部仕様は未検証**（open-questions C1–C3）

## 原則（CLAUDE.md 厳守事項の実装）
1. クライアントの「購入済み」主張では grant を作らない。grant を作るのは `apply_verified_purchase()` だけで、呼び出し元は
   - RevenueCat：Authorization ヘッダー一致（定数時間比較）の webhook → **REST API でトランザクションを再確認**して一致した場合のみ
   - `POST /v1/billing/sync`：認証ユーザー自身の ID で RevenueCat REST を照会した結果のみ
   - Stripe：raw body 署名検証済み webhook → **Checkout Session を Stripe API で再取得**し、`payment_status=paid`・metadata の order_id・client_reference_id・通貨 JPY・金額一致・livemode と環境の一致を確認
2. 返金・取消は当該注文由来の grant だけを失効。他注文の grant（例：先に買った単品）は残る（T07）。
3. `refunded`/`revoked` の注文は後から届いた成功イベントで復活しない（T09）。
4. sandbox と production は注文・権利とも別。prod デプロイは production のみ、他は sandbox のみ有効（T25）。
5. 所有者の異なる同一トランザクションは自動移管しない。`needs_review` にしてサポート対応（T12）。
6. 匿名 RevenueCat ID（`$RCAnonymousID:`）の購入は受け付けない（ログイン必須）。

## webhook 処理
受信 → `record_billing_event`（provider+environment+event_id で重複排除）→ 2xx。
同リクエスト内でベストエフォート処理、失敗・未確定は `retry`（指数バックオフ、最大8回で `dead`）。
定期実行 `POST /api/internal/billing-drain`（CRON_SECRET）で再試行。順不同（返金が先着）は `order_not_found` → retry で収束。

## RevenueCat の未検証点と対処
| 前提（記憶ベース） | 実装箇所 | 検証方法 |
|---|---|---|
| 非消費型購入は `NON_RENEWING_PURCHASE` | `classifyRevenueCatEvent` | sandbox 購入で実 webhook を受信し `billing_events.payload` を確認 |
| 返金は `CANCELLATION` + `cancel_reason=CUSTOMER_SUPPORT` | 同上 | sandbox で返金（Apple: StoreKit テスト／Google: Play Console）|
| `environment` は `SANDBOX`/`PRODUCTION`、`store` は `APP_STORE`/`PLAY_STORE` | `RevenueCatEvent` スキーマ | 同上 |
| REST v1 `GET /subscribers/{id}` の `subscriber.non_subscriptions[productId][]` に `store_transaction_id`, `is_sandbox`, `store` | `createRevenueCatRestVerifier` | `curl` で sandbox 顧客を取得 |
| 返金済みトランザクションが REST 応答から消える／区別できる | 返金時は webhook を採用、照合だけでは失効させない | 同上 |
未知のイベント型は `ignore` で記録のみ（権利に影響しない安全側）。

## 既知の制約・残課題
- Stripe の部分返金は権利を残し `needs_review`。ダッシュボードでの手動判断が必要。
- `billing/sync` のレート制限は未実装（Phase1：Upstash 等の外部ストアか DB テーブルで実装）。
- 決済レポートとの日次照合ジョブは Phase1。

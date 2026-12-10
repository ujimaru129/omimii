# API 契約 v1 — 実装との差分（2026-12-10）

基本は `docs/spec/API.md`。以下は実装で確定・追加した点。型は `packages/domain/src/api.ts`。

## 共通
- 実装済みパス：Next.js 配下のため `/api` プレフィックス付き（`/api/v1/...`）。
- 全レスポンス `Cache-Control: private, no-store`（ユーザー情報・署名 URL を共有キャッシュさせない）。
- エラー `{error:{code,message,requestId}}`。`code`：invalid_input / unauthenticated / forbidden / not_found / conflict / rate_limited / unavailable / internal。
- 入力は Zod の strict スキーマ（未知フィールドは 400）。**価格・金額はクライアントから受け取らない**。

## 実装済み
| Method/path | 備考 |
|---|---|
| GET /v1/products/:id | 認証任意。`ownedTrackIds`（重複警告用）、`purchasable`、`skuIds`（価格は含まない）、`webPrice`、`previewUrl`（独立短尺、public バケット） |
| POST /v1/media/ticket | `{trackId, purpose: stream\|download}` → `{url, stream:{url, headers:{authorization}}, expiresAt, assetVersion}`。`stream` を優先（チケットを URL に載せない）。未所有と存在しない ID はどちらも 403（推測不可、T02） |
| POST /v1/media/license | `{trackId, deviceId, assetVersion}` → `{license, expiresAt, serverTime}`。assetVersion 不一致は 409、未所有 403、端末上限 409 |
| PUT /v1/progress/:trackId | `{positionMs}`。所有確認、0..duration |
| POST /v1/billing/sync | `{provider: revenuecat\|stripe}` → `{status: verified\|pending, grantedTrackIds}`。pending は所有者衝突・未完了注文 |
| POST /v1/checkout | `{productId, idempotencyKey}` → `{url, orderId}`。既所有 409、販売外 409 |
| POST /v1/webhooks/revenuecat | Authorization 一致必須（401）。`{received, duplicate}` |
| POST /v1/webhooks/stripe | `Stripe-Signature` 検証（400） |
| DELETE /v1/account | 直近 5 分以内の認証が必要（403）。202 `{deletionId}` |
| POST /v1/admin/products/:id/publish | `{expectedVersion}`。editor＋MFA。ゲート不成立は 409（理由一覧） |
| POST /internal/billing-drain | `Authorization: Bearer CRON_SECRET`（非公開・運用用） |

## 未実装（Phase1）
GET /v1/catalog、GET /v1/casts/:slug、GET /v1/library、follows、admin assets upload/complete、delist API、reports、レート制限（429）。

# API 契約 v1 — 実装との差分（2026-12-10）

基本は `docs/spec/API.md`。以下は実装で確定・追加した点。型は `packages/domain/src/api.ts`。

## 共通
- 実装済みパス：Next.js 配下のため `/api` プレフィックス付き（`/api/v1/...`）。
- cursor は不透明な文字列（一覧の種類と並び順を含む）。別の一覧・別の並び順の cursor や改ざんされた cursor は 400。
- 全レスポンス `Cache-Control: private, no-store`（ユーザー情報・署名 URL を共有キャッシュさせない）。
- エラー `{error:{code,message,requestId}}`。`code`：invalid_input / unauthenticated / forbidden / not_found / conflict / rate_limited / unavailable / internal。
- 入力は Zod の strict スキーマ（未知フィールドは 400）。**価格・金額はクライアントから受け取らない**。

## 実装済み
| Method/path | 備考 |
|---|---|
| GET /v1/products/:idOrSlug | 認証任意。UUID（アプリ）と slug（Web の SEO URL）のどちらでも可。`description`・`artworkUrl`（承認済みのみ）を追加。`ownedTrackIds`（重複警告用）、`purchasable`、`skuIds`（価格は含まない）、`webPrice`、`previewUrl`（独立短尺、public バケット） |
| POST /v1/media/ticket | `{trackId, purpose: stream\|download}` → `{url, stream:{url, headers:{authorization}}, expiresAt, assetVersion}`。`stream` を優先（チケットを URL に載せない）。未所有と存在しない ID はどちらも 403（推測不可、T02） |
| POST /v1/media/license | `{trackId, deviceId, assetVersion}` → `{license, expiresAt, serverTime}`。assetVersion 不一致は 409、未所有 403、端末上限 409 |
| PUT /v1/progress/:trackId | `{positionMs}`。所有確認、0..duration |
| POST /v1/billing/sync | `{provider: revenuecat\|stripe}` → `{status: verified\|pending, grantedTrackIds}`。pending は所有者衝突・未完了注文 |
| POST /v1/checkout | `{productId, idempotencyKey}` → `{url, orderId}`。既所有 409、販売外 409。success_url は `/purchase/confirming?order=<orderId>` |
| GET /v1/orders/:id | 認証必須・購入者本人のみ（他人の注文・不正 ID はどちらも 404）。`{orderId, status: pending\|paid\|closed\|refunded, product{id,slug,title}, amount}`。pending の Stripe 注文は inbox を処理し、Checkout Session を Stripe API で再取得して照合する（webhook 遅延時の救済。付与は `apply_verified_purchase()` のみ）。Web の確認中画面がポーリングする |
| POST /v1/webhooks/revenuecat | Authorization 一致必須（401）。`{received, duplicate}` |
| POST /v1/webhooks/stripe | `Stripe-Signature` 検証（400） |
| DELETE /v1/account | 直近 5 分以内の認証が必要（403）。202 `{deletionId}` |
| GET /v1/catalog | 認証不要。`cursor, limit(1–50), kind, cast, tags(カンマ区切り・いずれか一致), q, duration(lte15\|16to60\|gt60)`。未知のパラメータは 400。公開中かつ販売期間内のみ、新しい順。`q` は作品名・キャスト名の部分一致（`%` `_` は文字として扱う）とタグ完全一致。`{items, nextCursor}` |
| GET /v1/casts | 認証不要。公開キャスト一覧（H01/H02 用）。画像は承認済みのみ |
| GET /v1/casts/:slug | 認証任意。プロフィール＋販売中作品。`following` はトークンがある時だけ true になり得る |
| GET /v1/library | 認証必須。`cursor, limit, sort(purchased\|played)`。トラック単位で 1 行（単品とセットの重複は 1 行）。`grant: active\|revoked\|blocked`。**メディア URL は返さない**（再生は都度 /media/ticket）。返金済みは `revoked`・`assetVersion: null` |
| GET /v1/follows | 認証必須。公開中キャストのみ |
| PUT /v1/follows/:castId | `{notify}` の冪等 upsert。非公開・存在しないキャストは 404 |
| DELETE /v1/follows/:castId | 常に 204（冪等） |
| POST /internal/billing-drain | `Authorization: Bearer CRON_SECRET`（非公開・運用用） |

## 運営 CMS `/v1/admin/*`（Phase1 スプリント2、型は `packages/domain/src/admin.ts`）
全ルート共通：認証必須（401）、`staff_roles` に該当ロールがない・MFA（aal2）でない場合は 403。**拒否も監査ログに残す**。成功した変更はすべて `audit_log` に記録。
ロール：特記なしは editor（admin は全ロールを含む）。契約の閲覧・登録は finance / admin、操作ログは admin のみ。
画面のボタン非表示は認可ではない：ロール・版・状態の判定はすべてサーバー（API と DB 関数）で行う。

| Method/path | 備考 |
|---|---|
| GET me | スタッフなら誰でも。`{userId, roles, mfa}`（MFA 前でも呼べる。画面の案内用） |
| GET overview | 件数（下書き・承認済み・公開中・QC 待ち・失敗）と QC 待ち／公開待ち／失敗ジョブ一覧 |
| GET audit | admin のみ。`?before=<id>` で 100 件ずつ、実行者のメールを結合 |
| GET/POST casts、GET/PATCH casts/:id | 契約は finance / admin にだけ返す |
| POST contracts | admin のみ。`{castId, agencyId?, adultVerified, startsAt, endsAt?, continuingAccess, termsRef, royaltyBps}` |
| POST tracks、GET/PATCH tracks/:id | 公開中・承認済み作品に入っているトラックは 409（内容を固定） |
| GET/POST products、GET/PATCH products/:id | `expectedVersion` 必須（楽観ロック、不一致 409）。編集すると版が上がり承認が無効になり、状態は下書きへ戻る。公開中は編集不可（409）。detail に `blockers`（公開条件の未達理由）と `approvals` |
| PUT products/:id/tracks | `{expectedVersion, trackIds}`。同じキャストのトラックのみ。SKU 登録後（収録確定後）は 409 |
| POST products/:id/skus、PATCH skus/:id | stripe は `environment: sandbox\|production`、ストアは `any`。作成時は無効 |
| POST products/:id/approve | `{expectedVersion}`。版に紐づく承認 |
| POST products/:id/publish | `{expectedVersion}`。公開条件をすべて満たし、かつ（既定で）公開者とは別の担当者の承認が必要。不成立は 409 と理由一覧 |
| POST products/:id/delist | `{reason}`。新規販売の停止のみ（購入済みの再生は止めない） |
| POST assets/upload | `{trackId, bytes, sha256, contentType}` → private バケットへの署名付き PUT URL（数分有効、サイズと Content-Type を署名に含む）。`contentType` は WAV（`audio/wav` ほか）か FLAC（`audio/flac` / `audio/x-flac`）、4 GiB まで。保存キーの拡張子は申告した形式（`.wav` / `.flac`）で、検査ジョブが中身の形式との一致を確認する |
| POST assets/:id/complete | `{previewStartSec?, previewSeconds?(30–90)}`。サーバーがオブジェクトを HEAD してサイズを照合し、検査ジョブを登録（冪等） |
| GET assets/:id/listen | QC 用の署名付き GET（300 秒）。聴いた記録は監査ログへ |
| POST assets/:id/review | `{passed, note?}`。試聴の合格時だけ public バケットへコピーして公開。差し戻し・再切り出しで public から削除 |
| POST jobs/:id/retry | 失敗ジョブの再実行。試聴は `{startSec, seconds}` で切り出し直し（公開中の試聴は即取り下げ） |
| POST images/upload・complete・review | キャスト画像・ジャケット。JPEG/PNG/WebP 5 MB まで。complete で先頭バイトを検査し、不正なら削除。差し替えると未審査に戻る |

## 未実装（Phase1）
reports、管理売上（スプリント5）、スタッフ権限の管理画面（SQL で付与）、レート制限（429）。

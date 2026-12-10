# API契約 v1
JSON UTF-8 / HTTPS / Bearer Supabase JWT（公開GET除く）。サーバーはJWT署名・issuer・audience・期限を検証し、user_idをトークンから決定。エラー {error:{code,message,requestId}}。400入力、401認証、403権利、404非公開、409状態競合、429制限、503一時障害。カーソルは不透明、limit最大50。ユーザー情報と署名URLを共有キャッシュしない。

| Method/path | 入力 | 返却/制約 |
|---|---|---|
| GET /v1/catalog | cursor, tags, cast, kind, q | 公開商品のみ、items,nextCursor |
| GET /v1/products/:id | optional auth | title,cast,tracks,durationMs,skuIds,webPrice,ownedTrackIds,preview URL |
| GET /v1/casts/:slug | none | public profile, products |
| GET /v1/library | auth,cursor | track/asset metadata, grant status（フルURLなし） |
| POST /v1/checkout | productId,idempotencyKey | Stripe Checkout URL/orderId。Web専用、価格サーバー設定 |
| POST /v1/billing/sync | provider | verified/pending、library更新。rate limit |
| POST /v1/webhooks/revenuecat | provider body | authenticated inbox, 2xx後処理 |
| POST /v1/webhooks/stripe | raw body | signature validated inbox |
| POST /v1/media/ticket | trackId,purpose=stream/download | url,expiresAt,assetVersion、権利確認必須 |
| POST /v1/media/license | trackId,deviceId,assetVersion | 署名済みoffline license、期限/ユーザー/端末に紐付け |
| PUT /v1/progress/:trackId | positionMs | 最新位置、duration以内、所有確認 |
| GET /v1/follows | auth | cast list |
| PUT /v1/follows/:castId | notify | idempotent upsert |
| DELETE /v1/follows/:castId | none | 204 |
| DELETE /v1/account | 再認証 | 退会処理ID、法定保存方針適用 |
| POST /v1/admin/assets/upload | trackId,kind,bytes,mime | upload URL,assetId、権限・サイズ制限 |
| POST /v1/admin/assets/:id/complete | checksum | queue transcode、サーバーで存在検証 |
| POST /v1/admin/products/:id/publish | expectedVersion（追加migration） | review/contract/QC/SKU検証、監査 |
| POST /v1/admin/products/:id/delist | reason | 新規販売停止、監査 |
| GET /v1/admin/reports | month,castId | 売上・返金・精算CSV、finance権限 |

管理CRUDはcast/contract/track/product/skuごとにGET/POST/PATCH。編集可能フィールドをallowlistし、契約や権利付与は汎用PATCHから除外。決済レポートは別の照合ジョブで取込。フロントの表示状態とサーバー権限は別。

購入権利判定の概念SQL（本番は環境とblockも確認）：
```sql
select exists(select 1 from purchase_grants g join orders o on o.id=g.order_id join tracks t on t.id=g.track_id
where g.user_id=$1 and g.track_id=$2 and g.revoked_at is null
and o.environment='production' and o.state in ('paid','partially_refunded') and not t.playback_blocked);
```
部分返金は該当track grantの個別失効または手動審査を定義するまで自動処理しない。公開終了は再生判定から独立。

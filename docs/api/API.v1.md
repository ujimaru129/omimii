# API 契約 v1 — 実装との差分（2026-12-10）

基本は `docs/spec/API.md`。以下は実装で確定・追加した点。型は `packages/domain/src/api.ts`。

## 共通
- 実装済みパス：Next.js 配下のため `/api` プレフィックス付き（`/api/v1/...`）。
- cursor は不透明な文字列（一覧の種類と並び順を含む）。別の一覧・別の並び順の cursor や改ざんされた cursor は 400。
- 全レスポンス `Cache-Control: private, no-store`（ユーザー情報・署名 URL を共有キャッシュさせない）。
- エラー `{error:{code,message,requestId,reason?}}`。`code`：invalid_input / unauthenticated / forbidden / not_found / conflict / rate_limited / unavailable / internal。`reason` はアプリが動作を変える必要がある場合だけ付く（`stale_asset`：新しい音源の版がある、`device_limit`：端末数の上限、`already_owned`、`not_for_sale`、`not_ready`、`version_conflict`。Phase2 で `feature_disabled`、`playlist_limit`、`report_duplicate`、`report_overlap`、`report_locked`、`month_closed`、`photos_frozen`、`publish_blocked`、`nothing_to_flag`、プレゼント（ADR-0032）で `gift_limit`・`gift_state` を追加）。付かない場合は従来どおり 3 項目。範囲外の数値・壊れた値・DB の制約に合わない値は `400 invalid_input`（DB の文は返さない。2026-12 の監査）。認証の鍵を取得できないとき（認証サービスの障害）は `503 unavailable`（ログアウトしない）。
- レート制限：外部 API を呼ぶ・アカウントを変える操作は利用者ごとに回数を制限し、超えると `429 rate_limited` と `Retry-After`（秒）ヘッダーを返す。billing/sync 12 回／分、checkout 10 回／分、`GET /v1/orders/:id` 40 回／分、退会 5 回／時（ADR-0012）。オフラインのライセンス（`/v1/media/license`・写真集・特典の license）は合わせて 300 回／分（2026-12 の監査）。
- 入力は Zod の strict スキーマ（未知フィールドは 400）。**価格・金額はクライアントから受け取らない**。

## 実装済み
| Method/path | 備考 |
|---|---|
| GET /v1/products/:idOrSlug | 認証任意。写真集のみ（`kind: photobook`、ADR-0020）は `tracks: []`・`previewUrl: null`・`photobook` あり、`purchasable` は写真集の所有で決まる（PREMIUM と同じくフラグ OFF の間は 404）。`artworkUrl` が無いときは 1 枚目の見本。`photobook`：PREMIUM（写真集＋ボイス、ADR-0018）のとき `{photoCount, samples: [{url, width, height, alt}], owned}`、それ以外は null。PREMIUM は `FEATURE_PHOTOBOOK_VIEWER` が OFF の間は 404。PREMIUM の `purchasable` は写真集の所有（`owned`）で決まり、音声を単品で持っていても写真集は未所有。UUID（アプリ）と slug（Web の SEO URL）のどちらでも可。`purchasable` は販売期間・公開中のキャスト・**有効な契約**（`product_on_sale()`）と未所有トラックの有無で決まる。契約が切れた作品もページは表示する（購入者が所有を確認できるように）が購入はできない。**カード限定の作品**（ADR-0040 §10）は、トラックか写真集を持っている人にだけ返し、ほかの人には 404（存在しない作品と同じ）。そのとき `purchasable: false`・`skuIds` はすべて null・`webPrice: null`。一覧・検索・キャストのページには出ない。`description`・`artworkUrl`（承認済みのみ）を追加。`ownedTrackIds`（重複警告用）、`purchasable`、`skuIds`（価格は含まない）、`webPrice`、`previewUrl`（独立短尺、public バケット）。`tracks[].chapters`：内訳・頭出し位置 `[{startMs, kind: voice\|asmr\|ambient\|loop, label}]` または null（Phase2 長尺、ADR-0015）。購入特典（ADR-0022）：`bonuses: [{kind, title}]`（審査済み・配信中のもの。`FEATURE_BONUS_CONTENT` が OFF の間は `[]`）、`bonusAccess`（ログイン中の人がこの作品の特典を開けるか）。ファイルの保存（ADR-0023）：`fileDownload: {audio, photos}`（作品の設定。`FEATURE_FILE_DOWNLOAD` が OFF の間はどちらも false。アプリは表示に使わない） |
| POST /v1/media/ticket | `{trackId, purpose: stream\|download}` → `{url, stream:{url, headers:{authorization}}, expiresAt, assetVersion, serverTime}`。`serverTime`（2026-12 追加）はサーバーの時刻：更新の時期は `expiresAt - serverTime` を端末の時計で数える。`stream` を優先（チケットを URL に載せない）。未所有と存在しない ID はどちらも 403（推測不可、T02） |
| POST /v1/media/license | `{trackId, deviceId, assetVersion}` → `{license, expiresAt, serverTime}`。assetVersion 不一致は 409 `reason: stale_asset`（新しい版を DL し直す）、未所有・再生停止中は 403、端末上限は 409 `reason: device_limit` |
| PUT /v1/progress/:trackId | `{positionMs}`。所有確認、0..duration |
| POST /v1/billing/sync | `{provider: revenuecat\|stripe}` → `{status: verified\|pending, grantedTrackIds}`。pending は所有者衝突・未完了注文 |
| POST /v1/checkout | `{productId, idempotencyKey}` → `{url, orderId}`。既所有 409、販売外 409。`FEATURE_PHOTOBOOK_VIEWER` が OFF の間の PREMIUM は 409 `reason: not_for_sale`（注文を作らない）。success_url は `/purchase/confirming?order=<orderId>` |
| GET /v1/orders/:id | 認証必須・購入者本人のみ（他人の注文・不正 ID はどちらも 404）。`{orderId, status: pending\|paid\|closed\|refunded, product{id,slug,title}, amount}`。pending の Stripe 注文は inbox を処理し、Checkout Session を Stripe API で再取得して照合する（webhook 遅延時の救済。付与は `apply_verified_purchase()` のみ）。Web の確認中画面がポーリングする |
| POST /v1/webhooks/revenuecat | Authorization 一致必須（401）。`{received, duplicate}` |
| POST /v1/webhooks/stripe | `Stripe-Signature` 検証（400） |
| DELETE /v1/account | 直近 5 分以内の認証が必要（403）。202 `{deletionId}` |
| POST /v1/auth/review-login | 認証不要。ストア審査用（ADR-0035）。`{email, code}` → `{tokenHash}`（アプリが `verifyOtp({token_hash, type: "magiclink"})` でセッションにする）。`FEATURE_REVIEW_LOGIN` が OFF か `REVIEW_LOGIN_UNTIL` を過ぎたら 404 `reason: feature_disabled`。アドレス・コードの違いはどちらも 401、staff のアカウントは 403、回数制限 429（接続元ごとに 10 分で 10 回、全体で 1 時間に 30 回） |
| GET /v1/catalog | 認証不要。キャストの契約が有効な作品だけ（契約終了で自動的に販売停止）。`cursor, limit(1–50), kind, cast, tags(カンマ区切り・いずれか一致), q, duration(lte15\|16to60\|gt60)`。未知のパラメータは 400。公開中かつ販売期間内のみ、新しい順。`q` は作品名・キャスト名の部分一致（`%` `_` は文字として扱う）とタグ完全一致。`{items, nextCursor}`。`kind` は `short\|story\|sleep\|premium\|photobook`（写真集の 2 種類は `FEATURE_PHOTOBOOK_VIEWER` が ON で写真の権利が有効なときだけ）。写真集のみの item は `trackCount: 0`・`durationMs: 0`・`photoCount`（審査済みの写真の数。写真集の 2 種類のみ）で、`duration` の絞り込みには出ない。`artworkUrl` が無い写真集は 1 枚目の見本 |
| GET /v1/casts | 認証不要。公開キャスト一覧（H01/H02 用）。画像は承認済みのみ |
| GET /v1/casts/:slug | 認証任意。プロフィール＋販売中作品。`following` はトークンがある時だけ true になり得る |
| GET /v1/library | 認証必須。`cursor, limit, sort(purchased\|played)`。トラック単位で 1 行（単品とセットの重複は 1 行）。`grant: active\|revoked\|blocked`。**メディア URL は返さない**（再生は都度 /media/ticket）。返金済みは `revoked`・`assetVersion: null`。`chapters`（作品ページと同じ形、プレイヤーの頭出し用） |
| GET /v1/follows | 認証必須。公開中キャストのみ |
| PUT /v1/follows/:castId | `{notify}` の冪等 upsert。非公開・存在しないキャストは 404 |
| DELETE /v1/follows/:castId | 常に 204（冪等） |
| GET /v1/playlists | 認証必須。Phase2 プレイリスト（ADR-0016、`FEATURE_PLAYLISTS`。OFF の間はすべての playlists API が 404 `reason: feature_disabled`）。`{items: [{id, name, version, trackCount, playableCount, durationMs, artworkUrls(最大4), updatedAt}]}`、更新の新しい順 |
| POST /v1/playlists | `{name(1–40), trackIds?(最大200、重複不可)}` → 201 詳細。新しく入るトラックはすべて所有（`has_track_access`）が必要で、1 つでも違えば 403 で何も作らない。21 個目は 409 `reason: playlist_limit` |
| GET /v1/playlists/:id | 詳細。`items` はライブラリと同じ形（`grant`・`assetVersion`・`positionMs`・`chapters`）、並び順どおり。返金済みは `grant: revoked` のまま残る。他人の ID・不正な ID は 404。メディア URL は返さない |
| PUT /v1/playlists/:id | `{name, trackIds, expectedVersion}` で名前・並び順・削除を一度に置き換え。版が古いと 409 `reason: version_conflict`。既にあるトラック（返金済みを含む）は残せるが、新しく入るトラックは所有が必要（403） |
| POST /v1/playlists/:id/items | `{trackId}` を末尾に追加。既にあれば何もせず同じ版を返す。未所有 403、200 本目を超えると 409 `reason: playlist_limit` |
| DELETE /v1/playlists/:id | 常に 204（他人のものは消えない）。作品・購入・ダウンロードには影響しない |
| POST /v1/events | 認証なし（ADR-0013）。`{platform: ios\|android\|web, events: [{name, productId}\|{name, trackId}]}`（1〜20 件、未知のキーは 400）。`name`：`view_product` `preview_start` `preview_complete` `checkout_start`（productId）、`play_start` `play_complete`（trackId）。202 `{accepted}`。公開中でない作品・存在しない ID は数えずに捨てる。日ごとの合計だけを保存し、利用者・端末・IP は保存しない。IP（HMAC）あたり 60 回／分、超えると 429 |
| GET /v1/photobooks | 認証必須。Phase2 写真集（ADR-0018、`FEATURE_PHOTOBOOK_VIEWER`。OFF の間はすべての photobooks API が 404 `reason: feature_disabled`）。この課金環境で閲覧できる写真集（支払い済み・一部返金で権利あり）。`{items: [{productId, slug, title, cast, photoCount, coverUrl, purchasedAt}]}` |
| GET /v1/photobooks/:productId | 認証必須。写真の一覧とチケット：`{productId, slug, title, cast, status, photos: [{id, position, width, height, alt, available, view, thumb}], expiresAt}`。`view` は**その購入者の注文の透かし入りコピー**（購入コード、長辺 3000px・横長は 4500×3000px まで、ADR-0021）。`status`：`ready` / `preparing`（コピーを作成中。`view` は null、クライアントは 4 秒ごとに読み直す）/ `failed`（作成に失敗。5 分後に開くと作り直しを依頼）。透かしの無い閲覧用ファイルは購入者には出さない。`view` / `thumb` は `{url, stream:{url, headers:{authorization}}}`（`stream` を優先、チケットは 5 分）。掲載停止の写真は `available: false`・`view` / `thumb` は null・`alt` は「掲載を終了した写真」。未所有・返金済み・存在しない ID・不正な ID はすべて 403。30 回／分を超えると 429 |
| POST /v1/photobooks/:productId/license | 認証必須。アプリで写真集を端末に保存してオフラインで見るためのライセンス（ADR-0026）。`{deviceId}`（8〜128 文字）→ `{license, expiresAt, serverTime}`。ライセンスは `P1.` で始まる Ed25519 署名（利用者・端末・写真集・課金環境、7 日）。未所有・返金済み・存在しない ID・不正な ID は 403、購入者のコピーがまだなら 409 `reason: not_ready`、端末が音声と合わせて 5 台を超えると 409 `reason: device_limit`、機能フラグ OFF は 404 |
| POST /v1/products/:id/bonuses/license | 認証必須。アプリで購入特典のボイス・動画を端末に保存してオフラインで再生するためのライセンス（ADR-0027）。`{deviceId}`（8〜128 文字）→ `{license, expiresAt, serverTime}`。ライセンスは `B1.` で始まる Ed25519 署名（利用者・端末・作品・課金環境、7 日。その作品のボイス・動画すべてに使う）。未所有・返金済み・存在しない ID・不正な ID は 403、審査済み・配信中のボイスか動画が無ければ 409 `reason: not_ready`、端末が音声・写真集と合わせて 5 台を超えると 409 `reason: device_limit`、`FEATURE_BONUS_CONTENT` OFF は 404。未ログインは 401 |
| GET /v1/products/:id/bonuses | 認証必須。購入特典（ADR-0022、`FEATURE_BONUS_CONTENT`。OFF の間は 404 `reason: feature_disabled`）。`has_bonus_access`（この課金環境で支払い済みの注文＋音声のある作品は有効な権利）が無い人と存在しない作品は同じ 403。写真集の作品は写真集のフラグも要る。1 分 30 回。`{productId, slug, title, status: ready\|preparing\|failed, expiresAt, items: [{id, kind, title, description, available, width, height, durationMs, media, thumb, saveable}]}`。`media` はメディアチケット（目的 `bonus`）：壁紙は**自分の注文の購入コード入りのコピー**（作成中は `status: preparing`・`media: null`、4 秒ごとに読み直す）、ボイス・動画は 15 分。配信停止の特典は `available: false`・題名「配信を終了した特典」・ファイルなし。`saveable` は壁紙だけ true。各特典の `bytes` はボイス・動画のファイルの大きさ（オフライン保存の空き容量の確認用。壁紙と配信停止のものは null） |
| GET /v1/files | 認証必須。ファイルを保存できる作品の一覧（ADR-0023、`FEATURE_FILE_DOWNLOAD`。OFF の間は 404 `feature_disabled`）。`{items: [{productId, slug, title, audio, photos}]}`（持っていて、作品の設定で許可されているもの） |
| GET /v1/products/:id/files | 認証必須。この作品の保存できるファイル（チケットは含めない）。持っていない人と存在しない作品は同じ 403。写真集の作品は写真集のフラグも要る。`{productId, slug, title, audio: {allowed, items: [{trackId, position, title, durationMs, bytes, fileName, available}]}, photos: {allowed, status: ready\|preparing\|failed, zipName, items: [{photoId, position, fileName, available}]}}`。写真は自分の注文の購入コード入りのコピーで、作成中は `preparing`（画面が読み直す） |
| POST /v1/products/:id/files/download | 認証必須。`{kind: "audio", trackId}` / `{kind: "photo", photoId}` / `{kind: "photos"}` → `{files: [{url, expiresAt, name}], expiresAt}`。URL はメディアチケット（目的 `file`、15 分、Worker が `Content-Disposition: attachment` を付ける）。音声は配信用 AAC、写真は購入コード入りのコピーだけ（透かしの無い閲覧用は渡さない）。写真の準備中は 409 `reason: not_ready`。配信停止のものは 403（まとめて保存では外す）。1 分 30 回・1 日 500 回（429）。保存は `file_downloads` に記録 |
| GET /v1/notifications/settings | 認証必須。Phase2 推しの新作のお知らせ（ADR-0019、`FEATURE_NOTIFICATIONS`。OFF の間は settings・push の API が 404 `reason: feature_disabled`）。`{enabled, quietStart, quietEnd, timeZone, showDetails, shopUpdates, giftUpdates, gifts, devices, notifyingCasts}`（`shopUpdates`：グッズの発送のお知らせ、既定オン。`giftUpdates`：贈ったプレゼントが受け取られた・戻ってきたお知らせ、既定オン（ADR-0032 §8）。`gifts`：`FEATURE_GIFTS` が ON で、この人がプレゼントを贈ったことがあるとき true。アプリはこのときだけプレゼントのスイッチを出す）。未保存なら既定（オフ、22:00〜08:00、Asia/Tokyo、作品名を出さない） |
| PUT /v1/notifications/settings | `{enabled, quietStart, quietEnd, timeZone, showDetails, shopUpdates?, giftUpdates?}` の置き換え（`shopUpdates`・`giftUpdates` 以外は必須、未知のキーは 400。`shopUpdates`・`giftUpdates` を省くと保存済みの値のまま。`false` にするとそれぞれの送信待ちを取り消す）。時刻は `HH:MM` の 15 分単位、開始と終了は別（おやすみ時間は必ずある）。`timeZone` は IANA 名（DB の一覧にないものは 400）。オフにすると送信待ちを取り消す。30 回／分 |
| GET /v1/account/email-settings | 認証必須。ご注文のお知らせメール（ADR-0033、`FEATURE_EMAIL_NOTICES`。OFF の間は 404 `reason: feature_disabled`）。`{updates, hasAddress, applies}`（`updates` 既定 true。`applies`：届くメールがある（ショップの ON、または `FEATURE_GIFTS` が ON でプレゼントを贈ったことがある）とき true。アプリはこのときだけスイッチを出す） |
| PUT /v1/account/email-settings | `{updates: boolean}`（未知のキーは 400）。`false` にすると送信待ちのメールを取り消す。30 回／分 → 保存後の設定 |
| PUT /v1/push/devices | `{token: "ExponentPushToken[...]", platform: ios\|android}` → `{registered: true}`。同じトークンが別のアカウントにあれば移す。1 アカウント 10 台まで（古いものから消す）。20 回／分 |
| DELETE /v1/push/devices | `{token}`。自分のトークンだけを外す。常に 204 |
| POST /internal/billing-drain | `Authorization: Bearer CRON_SECRET`（非公開・運用用） |

| GET /v1/shop/items・GET /v1/shop/items/:idOrSlug | 認証任意。グッズ・くじ（ADR-0031）。`?client=app&platform=ios\|android` でアプリ向け（くじは `FEATURE_SHOP_LOTTERY_IN_APP` のときだけ、`storeSkus` はデジタルくじのストア商品）。フラグが OFF のときは 404 `reason: feature_disabled`。`{id, slug, kind: goods\|lottery, lotteryMode, title, description, notes, imageUrl, cast, priceJpy, shippingJpy, shipsNote, maxPerOrder, stockLeft, stockTotal, status: on_sale\|upcoming\|sold_out\|ended, saleStartsAt, saleEndsAt, prizes: [{id, position, rankLabel, title, description, imageUrl, quantityTotal, quantityLeft, digital, digitalKind, lastOne}], storeSkus}`（`lastOne`：ラストワン賞（B38）。ボックスに入らず、`stockLeft` と確率に入らない） |
| POST /v1/shop/checkout | 認証必須。`{itemId, quantity, idempotencyKey}`（金額は受け取らない）→ `{url, orderId}`（Stripe Checkout、31 分で期限切れ、在庫は 45 分確保）。アプリからのデジタルくじは 409 `not_for_sale`。売り切れ 409 `sold_out`、未払いの確保が 3 件 409 `too_many_open_orders`、同じキーで終了済み 409 `checkout_closed`（クライアントは新しいキーでやり直す）。くじの決済画面はカード（Apple Pay・Google Pay を含む）だけ（ADR-0031 §13） |
| POST /v1/shop/cart/checkout | 認証必須。グッズのカート（ADR-0031 §11、B41）。`{lines: [{itemId, quantity}], idempotencyKey}`（1〜10 種類、同じ商品は 1 行、金額は受け取らない）→ `{url, cartId, orderIds}`（1 つの Stripe Checkout、送料は最も高いもの 1 回）。くじ・販売中でない商品は 409 `not_for_sale`、数量が商品の上限を超えると 400、1 つでも売り切れなら 409 `sold_out`（何も確保しない）、未払いの確保が 3 件（カートは 1 件と数える）で 409 `too_many_open_orders`、同じキーで終了済み 409 `checkout_closed`、同じキーで中身が違うと 409 `conflict`。`FEATURE_SHOP_GOODS` OFF は 404。運営は `POST /v1/admin/shop/carts/:id/ship`（support / finance / admin、`{note?, carrier?, trackingNumber?}`）で未発送の行をまとめて発送済みにする → `{ok, shipped}` |
| POST /v1/shop/reserve | 認証必須。アプリのデジタルくじだけ。`{itemId, platform, sku, idempotencyKey}` → `{orderId, sku, draws, reservedUntil}`。この後ストアで消耗型を購入し、RevenueCat の照合で支払い済みになる |
| GET /v1/shop/orders・GET /v1/shop/orders/:id | 認証必須。本人の注文だけ。1 件の取得は未払いのとき受信箱の処理と Stripe / RevenueCat の確認を行う（レート制限あり）。`{orderId, status: pending\|paid\|closed\|refunded\|needs_support, item, quantity, amount, shippingJpy, provider, fulfilment, shipsNote, shippedAt, tracking: {carrier, carrierLabel, number, trackingPage} \| null, shipTo, draws: [{seq, prizeId, rankLabel, title, imageUrl, digital, lastOne, revoked}], cart: {cartId, amount, shippingJpy, orders: [{orderId, itemId, title, quantity}]} \| null, createdAt, paidAt}`（`cart`：カートでまとめて払った注文。`amount` はカートの合計） |
| GET・PUT /v1/shop/buyer | 認証必須。くじと未成年（ADR-0031 §10）。`{birthMonth: "YYYY-MM" \| null, minor, monthlyLimitJpy, spentThisMonthJpy, remainingJpy}`。PUT `{birthMonth}` で一度だけ登録（同じ月は 200、違う月は 409 `age_locked`、未来・不正は 400）。くじの決済・確保は未登録で 409 `age_required`、上限を超えると 409 `minor_limit`。`FEATURE_SHOP_LOTTERY` OFF は 404 |
| GET /v1/shop/prizes | 認証必須。くじで当たったデジタル特典（返金された回を除く）。`{prizes: [{item, rankLabel, count, bonus: BonusItem}], status, expiresAt}`。壁紙は当選した注文の購入コード入りのコピー（B39）。作り終わるまで `media: null`・`status: "preparing"`、失敗は `"failed"` |
| POST /v1/shop/items/:id/prizes/license | 認証必須。アプリでくじで当たったボイス・動画を端末に保存してオフラインで再生するためのライセンス（ADR-0031 §6、B43）。`{deviceId}` → `{license, expiresAt, serverTime}`。ライセンスは `K1.` で始まる Ed25519 署名（利用者・端末・くじの商品 ID・課金環境、7 日）。そのくじの賞を持っていない（当たっていない・返金済み・存在しない ID）は 403、不正な ID は 404、持っている賞にボイス・動画が無い（配信停止を含む）は 409 `reason: not_ready`、端末が 5 台を超えると 409 `reason: device_limit`、`FEATURE_SHOP_LOTTERY` か `FEATURE_BONUS_CONTENT` が OFF は 404。未ログインは 401 |
| POST /v1/gifts | 認証必須。プレゼントの購入（ADR-0032、Web だけ）。`{productId, idempotencyKey, senderName (1〜20 文字), message (200 文字まで、空可), card: thanks\|birthday\|congrats\|simple}`（金額は受け取らない）→ `{url, orderId}`（Stripe Checkout、カードだけ）。販売中でない 409 `not_for_sale`、未払いの決済画面が 3 件 409 `too_many_open_orders`、支払い済みが 24 時間に 10 件・受け取り待ちが 20 件で 409 `gift_limit`。同じ `idempotencyKey` は未払いの間だけ同じ注文を返し、終わった注文（支払い済み・失敗など）なら 409。決済画面は 45 分で期限切れ。`FEATURE_GIFTS` OFF（写真集は `FEATURE_PHOTOBOOK_VIEWER` OFF も）は 404。10 回／10 分 |
| GET /v1/gifts/sent・GET /v1/gifts/sent/:id | 認証必須。贈った本人だけ。`{orderId, state, product: {id, slug, title, kind, castName, artworkUrl}, senderName, message, card, amount, createdAt, paidAt, expiresAt, claimedAt, link}`。`state`：unpaid\|ready\|claimed\|returned\|expired\|canceling\|kept\|refunded\|closed\|on_hold。`link` は ready のときだけ。1 件の取得は未払いのとき受信箱の処理と Stripe の確認を行う |
| POST /v1/gifts/sent/:id/reissue・cancel・keep | 認証必須。贈った本人だけ。reissue：受け取り前にリンクを作り直す（前のリンクは使えなくなる）。cancel：受け取り前に取り消す（要確認にしてサポートが返金）。keep：期限切れ・戻されたものを自分のライブラリに入れる（自分が持っていれば 409 `already_owned`）。できない状態は 409 `gift_state`。→ 更新後のプレゼント。30 回／分 |
| POST /v1/gifts/open | 認証任意。`{token}` → `{state, senderName, message, card, product, expiresAt, alreadyOwned}`。`state`：ready\|claimed_by_you\|already_claimed\|not_ready\|expired\|unavailable\|link_replaced\|own_gift\|not_found。名前・メッセージ・作品は ready と claimed_by_you のときだけ。30 回／分（未ログインは接続元ごと） |
| POST /v1/gifts/claim・POST /v1/gifts/return | 認証必須。`{token}`。claim → `{outcome, product}`（`outcome`：claimed\|already_claimed\|already_owned\|own_gift\|not_ready\|expired\|unavailable\|link_replaced\|not_found）。return（すでに持っている人が贈った人に戻す）→ `{outcome: returned\|not_owned\|…}`。20 回／10 分 |
| POST /v1/cards/check | 認証任意。ダウンロードカード（ADR-0040、`FEATURE_DOWNLOAD_CARDS`。OFF は 404 `reason: feature_disabled`、`CARD_CODE_SECRET` 未設定は 503）。`{code}`（ハイフン・空白・全角・小文字・O/0・I/L/1 の取り違えは吸収）→ `{state, product, expiresAt}`。`state`：ready\|already_owned\|redeemed_by_you\|used\|void\|expired\|not_available\|not_found。作品と期限は ready・already_owned・redeemed_by_you のときだけ。コードは本文で送る（URL に入れない。QR は `/redeem#コード` で、ページが # の後ろを読んで消す）。20 回／分（接続元ごと）、全体で 5,000 回／時 |
| POST /v1/cards/redeem | 認証必須。`{code}` → `{outcome, product}`（`outcome`：redeemed\|redeemed_by_you\|already_owned\|used\|void\|expired\|not_available\|not_found）。redeemed のとき `apply_verified_purchase('card', …)` で注文（`provider: card`、金額は発行時の 1 枚の価格）を作りライブラリに入る。already_owned はカードを使わない。同じカードを同時に使っても受け取れるのは 1 人。10 回／10 分 |

## 運営 CMS `/v1/admin/*`（Phase1 スプリント2、型は `packages/domain/src/admin.ts`）
全ルート共通：認証必須（401）、`staff_roles` に該当ロールがない・MFA（aal2）でない場合は 403。**拒否も監査ログに残す**。成功した変更はすべて `audit_log` に記録。
ロール：特記なしは editor（admin は全ロールを含む）。契約の閲覧は finance / admin、登録は admin、ロイヤリティ精算・支払先は finance / admin、注文・返金と決済通知は support / finance / admin（権利の停止だけは finance / admin）、操作ログは admin のみ。
画面のボタン非表示は認可ではない：ロール・版・状態の判定はすべてサーバー（API と DB 関数）で行う。

| Method/path | 備考 |
|---|---|
| GET me | スタッフなら誰でも。`{userId, roles, mfa}`（MFA 前でも呼べる。画面の案内用） |
| GET overview | 件数（下書き・承認済み・公開中・QC 待ち・失敗）と QC 待ち／公開待ち／失敗ジョブ一覧。`contractEnded`：販売中・販売停止の作品があるのに有効な契約がないキャスト（admin / finance のみ。他のロールには空配列） |
| GET audit | admin のみ。`?before=<id>` で 100 件ずつ、実行者のメールを結合 |
| GET/POST casts、GET/PATCH casts/:id | 契約は finance / admin にだけ返す |
| POST contracts | admin のみ。`{castId, agencyId?, adultVerified, startsAt, endsAt?, continuingAccess, termsRef, royaltyBps, royaltyMonths?, royaltyBase?, withholding?, cardRoyaltyBps?}`。`cardRoyaltyBps`：ダウンロードカードの料率（定価（税抜）にかける。null＝`royaltyBps` と同じ。ADR-0040 §15）。`endsAt` は**販売できる期間**、`royaltyMonths`（1〜240、null＝定めなし）は**各作品の初回公開から数えるロイヤリティ期間**で別物。`royaltyBase`：`net`（純売上、既定）/ `gross`（税抜売上）。`withholding`：個人への支払で源泉徴収する |
| POST tracks、GET/PATCH tracks/:id | 公開中・承認済み作品に入っているトラックは 409（内容を固定）。detail に `contentLocked`、`playbackBlocked`、`playbackBlockedReason`、`chapters`。PATCH は `chapters`（1〜50 件、最初は 0:00、時刻順で 10 秒以上の間隔、名前 1〜40 文字。null で削除）も受け付け、変換済みの音源があれば長さとの整合も確認（400） |
| POST tracks/:id/playback-block | admin のみ。`{basis}`（法的・契約上の根拠、10 文字以上）。**購入済みの人の再生を止める**（販売停止とは別）。チケット・ライセンスは 403、ライブラリは `blocked`。二重に止めても監査ログは 1 件 |
| POST tracks/:id/playback-unblock | admin のみ。`{note}`。監査ログに直前の根拠も残す |
| GET/POST products、GET/PATCH products/:id | `expectedVersion` 必須（楽観ロック、不一致 409）。編集すると版が上がり承認が無効になり、状態は下書きへ戻る。公開中は編集不可（409。タイトル・説明文の誤字は `correct` で直す）。detail に `blockers`（公開条件の未達理由）と `approvals` |
| PUT products/:id/tracks | `{expectedVersion, trackIds}`。同じキャストのトラックのみ。SKU 登録後（収録確定後）は 409 |
| POST products/:id/skus、PATCH skus/:id | stripe は `environment: sandbox\|production`、ストアは `any`。作成時は無効 |
| POST products/:id/approve | `{expectedVersion}`。版に紐づく承認 |
| POST products/:id/publish | `{expectedVersion}`。公開条件をすべて満たし、かつ（既定で）公開者とは別の担当者の承認が必要。不成立は 409 と理由一覧。長尺（`kind: sleep`）はさらにトラック 1 本・60〜180 分・内訳が音源と合うこと（`sleep_*`）と、`FEATURE_SLEEP_SHELF` が有効であること（`sleep_not_enabled`）が必要 |
| POST products/:id/card-only | 編集。`{cardOnly, expectedVersion}` → `{version}`。ダウンロードカード限定（ADR-0040 §10）の切り替え。公開中の作品を通常の配信に戻すときは、ストアの公開条件（SKU など）を満たさないと 409 `publish_blocked` と理由。版が違えば 409。操作ログ `product.card_only`。カード限定の作品は SKU なしで公開でき、公開した時点で収録内容が確定する。一覧の各作品と詳細に `cardOnly` |
| POST products/:id/delist | `{reason}`。新規販売の停止のみ（購入済みの再生は止めない） |
| POST products/:id/correct | 販売中・販売停止中の作品のタイトルと説明文だけを直す（ADR-0039）。`{from: {title, description}, title, description, reason}`（理由 5〜300 文字。説明は空で削除）。版は上げず承認・販売はそのまま。今の文章が `from` と違えば 409 `text_changed`、下書き・公開待ちは 409 `not_locked`、変更なしは 400。権限は編集。操作ログ `product.correct` に修正前後の全文と理由 |
| POST tracks/:id/correct | 販売中・販売停止中の作品に入っているトラックの題名と説明文だけを直す（ADR-0039）。本文・応答・409（`text_changed`・`not_locked`）は products/:id/correct と同じ。音源・内訳・タグは変えられない。操作ログ `track.correct` |
| POST assets/upload | 審査中・販売中・販売停止の作品に入っているトラックは 409（作品を編集して下書きに戻してから）。`{trackId, bytes, sha256, contentType}` → private バケットへの署名付き PUT URL（数分有効、サイズと Content-Type を署名に含む）。`contentType` は WAV（`audio/wav` ほか）か FLAC（`audio/flac` / `audio/x-flac`）、4 GiB まで。保存キーの拡張子は申告した形式（`.wav` / `.flac`）で、検査ジョブが中身の形式との一致を確認する |
| POST assets/:id/complete | `{previewStartSec?, previewSeconds?(30–90)}`。サーバーがオブジェクトを HEAD してサイズを照合し、検査ジョブを登録（冪等） |
| GET assets/:id/listen | QC 用の署名付き GET（300 秒）。聴いた記録は監査ログへ |
| POST assets/:id/review | `{passed, note?}`。試聴の合格時だけ public バケットへコピーして公開。差し戻し・再切り出しで public から削除 |
| POST jobs/:id/retry | 失敗ジョブの再実行。試聴は `{startSec, seconds}` で切り出し直し（公開中の試聴は即取り下げ） |
| GET products/:id/photobook | PREMIUM の写真一覧（状態・説明文・審査・見本・掲載停止・変換失敗の理由、確認用の署名付き GET URL）。`locked`（写真の構成が確定）・`readOnly`（公開中・販売停止中）・`rightsActive`。写真の権利の詳細 `rights` は finance / admin のみ（他は null） |
| POST photos/upload | `{productId, bytes(≤40MB), sha256, contentType: image/jpeg\|png\|webp}` → 201 `{photoId, position, upload}`（private バケットへの署名付き PUT）。下書き以外・注文のある作品は 409 `photos_frozen`、121 枚目は 409 `photo_limit`、PREMIUM 以外は 400 |
| POST photos/:id/complete | サーバーが保存先を HEAD し、先頭のシグネチャを確認して変換ジョブ（`photo_process`）を登録（冪等）。画像でなければ 400 |
| POST photos/:id/retry | 変換に失敗した写真の再実行 |
| DELETE photos/:id | 204。下書きのみ。保存先のファイル（マスター・各サイズ・見本）も削除し、番号を詰める |
| PUT products/:id/photos/order | `{expectedVersion, photoIds}`（全件）。下書きのみ。版が上がる |
| PUT photos/:id/alt | `{altText}`（1〜200 文字、改行・制御文字不可）。公開後の修正は版を上げない |
| POST photos/:id/review | `{approved, note?}`。差し戻しは理由（3 文字以上）必須。承認を外すと見本も取り下げ |
| POST photos/:id/sample | `{sample}`。審査済みの写真の見本サイズを public バケットへコピーして作品ページに出す（最大 3 枚、超えると 409 `sample_limit`）。外すと公開コピーを削除 |
| POST photos/:id/block・unblock | admin のみ。block は `{basis}`（10 文字以上）で**購入者からも見えなくする**。unblock は `{note}` |
| POST products/:id/photo-rights | admin のみ。`{id?, holder, termsRef, startsAt, endsAt, continuingAccess}`（`id` があれば更新）。PREMIUM のみ |
| GET products/:id/bonuses | 購入特典（ADR-0022）の一覧：種類・状態・題名・説明・契約の参照・審査・公開済み（`released`）・配信停止・変換失敗の理由・確認用の署名付き GET URL。`uploadedByMe`（自分のアップロードは審査できない）、`enabled`（フラグの状態） |
| POST bonuses/upload | `{productId, kind: wallpaper\|audio\|video, bytes, sha256, contentType}`。壁紙 JPEG/PNG/WebP ≤40MB、ボイス WAV/FLAC ≤2GB、動画 MP4/MOV ≤4GB。1 作品 30 個まで → 201 `{bonusId, position, upload}`（private バケットへの署名付き PUT） |
| POST bonuses/:id/complete | サーバーが保存先を HEAD・先頭のシグネチャを確認して変換ジョブ（`bonus_process`）を登録 → 202。形式が違えば 400 |
| POST bonuses/:id/retry | 変換に失敗した特典の再実行 → 202 |
| PUT bonuses/:id/text | `{title(≤60), description(≤500), rightsRef(≤200)}`。公開済み（購入者に見えた後）は 409 `bonus_released` |
| POST bonuses/:id/review | `{approved, note?}`。アップロードした本人は 403。承認には題名・説明・契約の参照が要る。差し戻しは理由必須。販売中の作品なら承認と同時に公開済みになる |
| DELETE bonuses/:id | 204。公開済みは 409 `bonus_released`（管理者の配信停止を使う） |
| PUT products/:id/bonuses/order | `{bonusIds}`（全件）。公開済みの特典があっても並べ替えはできる |
| GET products/:id/file-download | ファイルの保存の設定（ADR-0023、editor 以上）：`{productId, enabled（フラグ）, applicable: {audio, photos}（作品の種類で選べるもの）, audio, photos, rightsRef, approvedAt, pending: {audio, photos, rightsRef, requestedAt, requestedByMe} \| null, reviewNote, downloads30d}` |
| PUT products/:id/file-download | `{audio, photos, rightsRef?}` → `{result: applied\|pending}`。許可を広げるときは `rightsRef` 必須で申請（`pending`）、狭める・止めるときはすぐに反映（`applied`、申請中の内容も取り消す）。作品の種類で選べないものは 400 |
| POST products/:id/file-download/review | `{approved, note?}`。申請した本人は 403、申請が無ければ 409。差し戻しは理由（3 文字以上）必須 |
| POST bonuses/:id/block・unblock | admin のみ。block は `{basis}`（10 文字以上）、unblock は `{note}`。監査ログに残る |
| POST images/upload・complete・review | キャスト画像・ジャケット。JPEG/PNG/WebP 5 MB まで。complete で先頭バイトを検査し、不正なら削除。差し替えると未審査に戻る |

### ロイヤリティ精算（finance / admin、型は `packages/domain/src/royalty.ts`、ADR-0011）
金額は円の整数。分配額だけ 1/10000 円単位（`royaltyE4` = 分配対象額 × 料率 bps）で持ち、タレントごとの月合計で 1 回だけ切り捨てる。月は日本時間。集計対象はサーバーの課金環境（dev / staging は sandbox、prod は production）の注文だけ。

| Method/path | 備考 |
|---|---|
| GET royalties/months | 直近 12 か月と確定済みの月、`firstOpenMonth`（次に確定する月）、`currentMonth` |
| GET royalties/statement?month=YYYY-MM | 既定は先月。`state: open`（見込み、現在の契約と率で毎回計算）/ `closed`（確定時の明細と率で固定）。`closeBlocked`：`closed` / `not_next`（前の月が未確定）/ `not_ended`。`casts[]`：タレント（＋支払先）ごとの行。`payee` は事務所があれば事務所、なければ本人で、担当者名・メールを含む。`lines[]` は作品 × 決済 × 売上／返金。返金は返金した月に、元の売上の金額（確定済みならその値）を逆符号で計上する。各行の `feeSource`（`actual`：支払レポートの実額 / `estimate`：概算率）、タレントごとの `adjustments[]`・`adjustment`・`carryOut`（返金が売上を上回った額。支払は 0 で、確定時に翌月へ繰り越す）。`canAdjust`、`coverage[]`（決済ごとの売上件数と実額の件数）、`payoutIssues`（照合の未確認の件数）（ADR-0017） |
| GET royalties/statement.csv?month=&q=&castId=&agencyId= | UTF-8（BOM 付き）・CRLF。`q` は画面の検索と同じ条件（タレント・事務所・担当者・メール・作品、ひらがな／カタカナ・全角／半角を区別しない）。明細行・返金行・タレント計の行、計算式の列を含む。`=`・`+`・`-`・`@` で始まる文字列セルは先頭に `'` を付けて数式として実行されないようにする。書き出しは監査ログに残す |
| POST royalties/close | `{month}`。次に確定すべき月（`firstOpenMonth`）で、かつ日本時間でその月が終わっている場合だけ。それ以外は 409（`not_next_month` / `month_not_ended`）。その月と、確定済みの月に遅れて届いた注文・返金を明細として固定する。取り消しはできない |
| GET/PUT royalties/settings | 消費税率・手数料（App Store / Google Play / Stripe、概算）・源泉徴収率（基準額以下／超過部分）・基準額。bps で指定。変更は未確定の月にだけ反映され、変更前後の値を監査ログに残す |
| POST royalties/adjustments | `{month, castId, agencyId, amount, reason}`（ADR-0017）。円の整数（0 以外、±1,000 万円まで）、理由 5〜200 文字。次に確定する月以降・今月までの未確定の月だけ（確定済みは 409 `month_closed`、未来の月・次に確定する月より前は 400）。分配額に足してから源泉徴収を計算する。201 `{id}`、監査あり |
| DELETE royalties/adjustments/:id | 204。確定済みの月は 409 `month_closed`、前月からの繰越（確定時に自動で作る）は 409 |
| GET payees | 事務所（所属タレント付き）と、事務所に所属しないタレント。担当者名・メールと現在の契約条件 |
| GET/POST agencies、PATCH agencies/:id | `{name, contactName?, contactEmail?}`。名前の重複は 409。監査ログには変更した項目名だけを残し、連絡先の値は残さない |
| PUT casts/:id/payment-contact | `{contactName, contactEmail}`。本人に直接支払う場合の連絡先 |

### 支払レポートの照合（finance / admin、型は `packages/domain/src/payouts.ts`、ADR-0017）
レポートは注文の権利を付けも止めもしない。対象はサーバーの課金環境だけ。購入者のメール等の列は保存しない。

| Method/path | 備考 |
|---|---|
| GET payouts/reports | 取り込んだレポート（決済・期間・ファイル名・行数・入金額・手数料・照合の未確認数・対象外の行数・確定済みの月の根拠になっているか `locked`） |
| POST payouts/reports | `{provider: app_store\|google_play\|stripe, filename, content}`（本文は 1,000 万文字・10 万行まで）。201 `{report, inserted, duplicates}`。読めない形式は 400 `invalid_input`（`missing_columns: …` / `bad_amount` / `bad_date` / `mixed_period` など）。同じファイル・新しい行がない場合は 409 `report_duplicate`、期間が重なる App Store のレポートは 409 `report_overlap` |
| DELETE payouts/reports/:id | 204。確定した月の手数料の根拠になったレポートは 409 `report_locked` |
| GET payouts/issues?reportId= | 照合の結果（最大 1000 件）。`kind`：`not_found` / `amount_mismatch` / `refund_missing` / `partial_refund_missing` / `count_mismatch`（App Store） / `price_mismatch` / `not_in_report`（`reportId` を指定しないときだけ）。注文の状態・要確認か・確認済みか |
| POST payouts/lines/:id/flag | 返金行の注文を要確認にする（`needs_review` と理由を付けるだけ。判断は `orders/:id/review`）。`{orderId}`。返金行でない・注文がない場合は 404、支払い済み・一部返金以外は 409 `nothing_to_flag` |
| POST payouts/lines/:id/ack | `{note}`（5〜200 文字）。確認済みにして一覧から外す |

### 注文・返金・決済通知（support / finance / admin、型は `packages/domain/src/orders.ts`、ADR-0012）
返金そのものは各ストア・Stripe の管理画面で行う（返金通知で権利が自動で止まる）。ここは調べる・判断する・再実行するための API。対象はサーバーの課金環境の注文だけ。

| Method/path | 備考 |
|---|---|
| GET billing/attention | `{needsReview, deadEvents, retryEvents, supportEvents, staleCheckouts}`（要確認の注文、停止した通知、再試行待ち、人の判断が要る通知（90 日）、1 時間以上支払い待ちの Web 注文） |
| GET orders?q=&state=&provider=&review=1&cursor= | 新しい順に 30 件。`q`：注文 ID・ユーザー ID（UUID）、アプリの問い合わせ ID（`1a2b3c4d` または `1a2b3c4d-YYYYMMDDhhmm`）、メール（`@` を含むと前方一致）、それ以外はストア取引 ID・PaymentIntent・Checkout Session の完全一致。`q` を指定した検索は監査ログに残す（検索語は残さず、種類と件数だけ）。`K7Q2-M9XD` の形（ハイフン付き）は写真集の購入コード（ADR-0021、種類 `mark_code`）として、そのコードの注文を探す |
| GET orders/:id | 注文、購入者のメール（退会済みは null）、付与した権利（トラックごとの付与・停止、他の注文でも所有しているか）、有効なオフラインライセンス数、関連する決済通知、`photobookMark`（写真集の注文のとき `{code, state: queued\|ready\|failed\|purged, copies}`、それ以外は null。ADR-0021）。閲覧は監査ログに残す。`refundGuide`（返金の目安、ADR-0024）：`{handledBy: operator\|store, day（購入日が 1、日本時間）, deadline（誤購入の申し出の期限）, filesSaved, playedRatio（最後の再生位置の合計 ÷ 長さの合計。音声なしは null）, photobookViewingUnknown, pastRefunds, accidental: eligible\|not_eligible, reasons: [not_paid\|store\|past_window\|files_saved\|played]}`。判断はスタッフ、返金は決済会社の管理画面 |
| POST orders/:id/review | `{decision: keep\|revoke, note}`（note は 5〜1000 文字）。要確認の注文だけ（それ以外は 409 `not_flagged`）。keep は support / finance、revoke は finance / admin（support は 403）。revoke は支払い済み・一部返金の注文だけ（409 `nothing_to_revoke`）で、この注文の権利とライセンスを止める。`{outcome}` |
| POST orders/:id/recheck | 202 `{queued: true}`。ダウンロードカードの注文は 409（確認する決済会社がない）。決済会社への再確認を依頼する（管理画面の API は決済の鍵を持たないため、照合ジョブが 1 分以内に実行し、結果を注文詳細の `recheckNote` に残す）。退会済み・Session のない Web 注文は 409。20 回／分 |
| GET billing-events?status=attention\|dead\|retry\|support | 最大 200 件。`note` は処理結果（成功時）またはエラー（失敗時） |
| POST billing-events/requeue | `{provider, eventId}`。`dead` / `retry` の通知の試行回数を 0 に戻し、次の cron で処理する。処理済みは 409、存在しなければ 404。監査あり |

### ダウンロードカード（support / finance / admin、型は `packages/domain/src/cards.ts`、ADR-0040）
発行と書き出しは `FEATURE_DOWNLOAD_CARDS` が OFF でもできる（`CARD_CODE_SECRET` は必要。ないと 503）。コードは DB に保存しない（SHA-256 だけ）。書き出すたびに秘密鍵から作り直す。

| Method/path | 備考 |
|---|---|
| GET cards | support・finance。`{enabled, configured, batches[], redeemPageUrl}`（`redeemPageUrl` は全カード共通の受け取りページのアドレス。カードの QR と文字に使う。`WEB_BASE_URL` がなければ null）（ロットごとに枚数・使用済み・無効・取り消しの数、`sold`（記録した販売−返品の枚数）、`soldAmount`（その金額）） |
| GET cards/products | finance。発行できる作品（販売中が先、500 件まで） |
| POST cards/batches | finance。`{productId, label (1〜60), quantity (1〜5000), unitPriceJpy, expiresAt (ISO\|null)}` → 201 ロット。過去の期限は 400。カード用の SKU（`card-<作品ID>`）を自動で作る。監査 `card.issue` |
| GET cards/batches/:id/csv | finance。一覧 CSV（UTF-8 BOM）：カード番号・コード・引き換え URL（QR）・作品・ロット・有効期限（日本時間の日付）・状態。`?format=print` は入稿用（バリアブル印刷）：BOM なし・英数字だけ、未使用のカードだけ 1 行 1 枚、列は `card_no,lot,serial,code,url,#qr,expires`（`serial` は 4 桁、`#qr` は url と同じ値で InDesign のデータ結合が QR を作る列名、`expires` は `YYYY/MM/DD`、期限なしは空）。無効にしたロットは見出しだけ。秘密鍵が発行時と違えば 409 `secret_changed`。`WEB_BASE_URL` がなければ 503。監査 `card.export`（コードは残さない） |
| POST cards/batches/:id/void | support・finance。`{reason}`（5〜300 文字）。未使用のカードをすべて無効に。すでに無効は 409 `already_void`。監査 `card.batch_void` |
| GET cards/batches/:id/sales | finance。販売・返品の記録（新しい順）`{items[], counterparties[], rate}`（`rate` はこのロットの作品のタレントの今の契約の `{royaltyBps, cardRoyaltyBps}`、契約がなければ null。`counterparties` は前に記録したお店・イベントの名前、新しく使った順に 100 件まで。入力の候補）。各記録は `kind`（sale\|return）・`channel`（direct\|shop）・`bookedOn`（計上日。新しい順はこの日）・`soldOn`（販売日・戻った日）・`quantity`・`unitAmountJpy`・`amount`（返品は負）・`counterparty`・`note`・`createdByEmail`・`locked`（ロイヤリティの月を確定済みで削除できない）。監査 `card.sale_read` |
| POST cards/batches/:id/sales | finance。`{kind, channel, soldOn (YYYY-MM-DD、販売日), bookedOn? (YYYY-MM-DD、計上日。省略・null＝今日), quantity (1〜5000), unitAmountJpy, counterparty? (≤80), note? (≤200), royaltyBps? (0〜10000、null＝タレントのカードの料率)}` → 201 `{sale, batch}`。発行枚数（1 枚ずつ無効にした分を除く）より多くは 409 `more_than_issued`、売れた枚数より多い返品は 409 `more_than_sold`、無効にしたロットへの販売は 409 `batch_void`（返品はできる）、有効期限より後の販売日の販売は 409 `batch_expired`、ロイヤリティを確定した月の計上日は 409 `month_closed`、未来の日付・発行より前の販売日・計上日より後の販売日は 400。計上日の月のロイヤリティに入る（ADR-0040 §15）。監査 `card.sale`／`card.sale_return` |
| GET royalties/card-rates | finance。タレントごとの今の契約とカードの料率 `{items[{castId, name, agencyName, contractId, royaltyBps, cardRoyaltyBps}]}` |
| PUT royalties/card-rates | finance。`{castId, cardRoyaltyBps (0〜10000\|null)}` でタレントの今の契約（開始済みで一番新しいもの）のカードの料率を変える → 一覧。契約がなければ 409 `no_contract`。監査 `contract.card_rate`。確定していない月の販売に効く |
| GET cards/sales/summary?month= | finance。お店ごとの集計。`month` は `YYYY-MM`（省略は日本時間の今月）か `all`。→ `{month, months[], rows[], total}`。`rows` は売り先・お店の名前（前後の空白を除き NFKC でそろえる。なしは null）・ロットごとの `sold`・`returned`・`net`・`amount`（税込、返品を引いた額）。お店が先、名前・作品名の順。`months` は記録のある月（新しい順）。`format=csv` は CSV（UTF-8 BOM、最後に合計の行）、監査 `card.sale_export` |
| DELETE cards/sales/:id | finance。確定前の記録だけ削除 → `{batch}`。確定済みの月の記録は 409 `month_closed`（返品として記録する）、返品が販売より多くなる削除は 409 `returns_exceed_sales`、ないときは 404。監査 `card.sale_delete` |
| GET cards/lookup?q= | support・finance。カード番号（`K7Q2M9-0042`）かコードで 1 枚を調べる |
| POST cards/:id/void | support・finance。`{reason}`。未使用のカードだけ（ほかは 409 `not_active`）。監査 `card.void` |
| POST cards/:id/revoke | finance。`{reason}`。引き換え済みのカードの注文を `apply_refund(…,'revoke')` で取り消す（ライブラリから外れ、売上から引かれ、二度と戻らない）。引き換え済みでなければ 409 `not_redeemed`。監査 `card.revoke` |

### 売上（finance / admin、型は `packages/domain/src/insights.ts`、ADR-0013）
対象はサーバーの課金環境の確定取引だけ。日付は日本時間、期間は最大 366 日。売上は支払い日、返金・権利停止は返金日に数える。

| Method/path | 備考 |
|---|---|
| GET sales?from=YYYY-MM-DD&to=YYYY-MM-DD&castId= | `{totals{gross, orders, refunds, refundAmount, netOfRefunds, buyers, otherCurrencyOrders, unknownAmountOrders}, funnel, daily[], byProvider[], byProduct[], byCast[], ops{needsReview, deadEvents, failedJobs, plays}}`。ダウンロードカードは、記録した販売を計上日に**定価 × 枚数**で数え（`orders`・`refunds` はカードの枚数、卸値は使わない）、受け取り（注文）は数えない。円のみ合計（他通貨は件数だけ）、金額未確定の注文は 0 円で数えて件数を返す。手数料・税は差し引かない |
| GET reports/sales.csv?from=&to=&castId= | 注文単位の CSV（UTF-8 BOM・CRLF・数式になる文字列は `'` 付き）：日付・種別（売上／返金）・注文 ID・作品・キャスト・決済・金額（返金はマイナス）・通貨・現在の状態・数量（注文は 1、カードの販売の記録はその枚数、状態は「カードの販売（記録）」「カードの返品（記録）」）。購入者の情報は含めない。出力は監査ログ `sales.export` |

### 内部（cron）
| Method/path | 備考 |
|---|---|
| GET /api/health | 認証なし（外形監視用、ADR-0014）。`{ok, checks: {database: {ok, ms}}}`、異常時 503。版数・ホスト・エラー文は返さない |
| GET /api/internal/ops-status | `Authorization: Bearer <CRON_SECRET>`。`{ok, environment, alerts: [{code, severity: page\|ticket, count, message}], counts}`。`page` があれば 503。対応は `docs/runbook.md` |
| POST /api/internal/notifications-run | `Authorization: Bearer <CRON_SECRET>`。5 分ごと（ADR-0019）。新作の配信先作成 → 時刻になったものを利用者ごとに 1 通にまとめて送信 → グッズの発送のお知らせ（ショップのフラグが ON のときだけ。ADR-0031 §7）→ Expo の受領確認 → 古い履歴の削除。`{enabled, fannedOut, users, shopUsers, sent, retried, failed, devicesDisabled, receiptsChecked}`。フラグ OFF なら送らずに `enabled: false`。フラグ ON で `PUSH_SENDER` 未設定なら 500 |
| POST /api/internal/email-run | `Authorization: Bearer <CRON_SECRET>`。5 分ごと（ADR-0033）。時刻になったお知らせメールを、送る前の確認（出来事が成り立つ・止めていない・プッシュが送られていない）の後、利用者ごとに 1 通にまとめて送る → 古い履歴の削除。`{enabled, emails, sent, retried, failed, halted, alert}`。送信事業者が 429 を返したらその回を止めて 5 分後に、401 / 403（鍵が無効）なら止めて **503**（`alert: true`、監視用）。1 回は 40 秒まで。フラグ OFF なら送らずに送信待ちを取り消す。フラグ ON で `EMAIL_SENDER` 未設定なら 500 |
| POST /api/internal/billing-drain | `Authorization: Bearer <CRON_SECRET>`。毎分。受信箱の再処理（50 件）と照合（`reconcileBilling`：10 分以上動きのない Stripe 注文を Session から読み直し、支払い済みは付与・期限切れは閉じる。セッションのない注文は 24 時間で閉じる。再確認の依頼を実行）。`{drain, reconcile}`。停止した通知・エラーがあればログに `billing needs attention` |

## 未実装（Phase1）
スタッフ権限の管理画面（SQL で付与）。キャスト向けの売上レポート（事務所ポータルは Phase1 対象外）。

# 運営者設定手順（Phase0）

開発者が代行できない／承認が必要な作業。**本番課金・本番デプロイ・実データアップロードは運営者承認まで行わない**（CLAUDE.md）。
秘密値はパスワード管理ツール等で管理し、チャット・Git・アプリバンドルに入れないこと。

## 1. 名称・法務（Phase0 ゲート）
- [x] 名称決定：**memimi / メミミ**（2026-12-29 に omimii から変更、open-questions B1）
- [ ] 弁理士に J-PlatPat の称呼検索を依頼（メミミ／ミミ・メミ・メミー類似、第9類・第35類・第41類・第42類）→ 出願
- [ ] ドメイン取得（memimi.jp / memimi.com）と SNS ハンドル確保
- [ ] 環境変数 `BRAND_NAME=memimi` `BRAND_NAME_KANA=メミミ` `BRAND_TAGLINE=見るたび、聴くたび、好きになる。`（既に omimii・旧コピーを設定している環境は書き換える）
- [ ] 国内 App Store / Google Play で同名・類似名の確認
- [ ] 運営法人名・特商法表示・プライバシーポリシー・利用規約の起案 → 利用規約と特商法の表記は下書きを画面に掲載済み（ADR-0025）。残りは次の 3 つ
  - [ ] 事業者の情報を設定：`LEGAL_SELLER` `LEGAL_MANAGER` `LEGAL_REPRESENTATIVE`（代表者、法人の場合） `LEGAL_ADDRESS` `LEGAL_PHONE` `LEGAL_PHONE_HOURS` `LEGAL_EMAIL` `LEGAL_CONTACT_URL` `LEGAL_COURT` `LEGAL_EFFECTIVE_DATE`（Web のサーバーとアプリのビルドの両方。`.env.example`）
  - [ ] 未決の決まり（規約の変更の告知期間、購入済みの作品を止めるときの補償、サービス終了の告知期間と終了時の扱い、アプリの対応 OS）を決めて開発側に伝える（`packages/domain/src/legal.ts` の【運営者確認待ち】）
  - [ ] 専門家の確認（open-questions B34）を受けたら `LEGAL_APPROVED=true`。空欄が残っている間は true でも「下書き」と表示し、検索エンジンにも載せない
  - [x] プライバシーポリシーの本文 → 下書きを画面に掲載（ADR-0025 追記）。残り：ホスティング事業者（B10）・確認コードのメールの送信事業者・外国の事業者の情報の示し方・保存期間（購入の記録〔案 7 年〕・通信の記録〔案 90 日〕・お問い合わせ〔案 3 年〕、B6）・開示請求の手数料〔案 無料〕を決めて開発側に伝える
- [ ] 出演者契約ひな形：販売/配信/宣伝許諾期間、取り下げ時の既購入者提供（`continuing_access`）、写真・音声許諾、**AI 学習・音声複製の禁止**、成人確認方法
- [ ] 退会時の法定保存年限（会計帳簿）を確認 → ADR-0008 を確定

## 1.5 認証（Phase1 スプリント1）
- [ ] Supabase Auth：メールの OTP（コード）ログインを有効化し、メールテンプレートに `{{ .Token }}` を表示する（マジックリンクではなくコード入力にするため）。文面は `BRAND_NAME=… WEB_BASE_URL=https://… pnpm auth:email-templates` で `dist/auth-email/` に書き出し、Authentication → Emails → Templates の「Confirm signup」（`confirmation.*`）と「Magic link」（`magic_link.*`）に件名と HTML を貼る。Email OTP expiration は 600 秒（10 分。変えるときは `AUTH_OTP_EXPIRY_MINUTES` も同じに）（ADR-0034、C58）
- [ ] 送信元メール（独自 SMTP）を設定。Supabase 標準の送信は回数制限が厳しく本番には使えない
- [ ] アプリには公開用（anon / publishable）キーだけを設定する。service role キーは入れない
- [ ] **ストア審査用のログイン**（ADR-0035）：審査用アドレス（運営者が受信できるもの）でアプリから一度ログインしてアカウントを作り、sandbox で作品を購入済みにする。審査に出す前に、サーバーの環境変数 `REVIEW_LOGIN_EMAIL`・`REVIEW_LOGIN_CODE`（ランダムな 10 桁）・`REVIEW_LOGIN_UNTIL`（審査が終わりそうな日時）を入れて `FEATURE_REVIEW_LOGIN=true`。コードは審査メモにだけ書く。審査が通ったら `false` に戻す。このアカウントに staff の役割を付けない（付いていると拒否される）

## 2. ストアアカウント（sandbox 用）
- [ ] Apple Developer Program（法人）／App Store Connect：アプリ作成（Bundle ID）、有料アプリ契約、**非消費型**アプリ内課金を PoC 用に 2 件（単品・セット）作成、Sandbox テスター作成
- [ ] Google Play Console：アプリ作成、**一回限りの購入（非消費）** を 2 件、ライセンステスター登録、内部テストトラック
- [ ] 価格点確認：480 円・1,650 円が両ストアに存在するか（open-questions B3）
- [ ] SKU 命名：`<SKU_PREFIX>.<product_slug>`（例 `jp.example.audio.short_1_1`）。ブランド名は入れない
- [ ] **アプリのビルド（EAS）**：`apps/mobile/eas.json` の 3 種（development・preview・production）。ビルド時の環境変数（どれも秘密ではない）：`APP_VARIANT`（eas.json が入れる。アプリ名が production は `BRAND_NAME`、preview は「… β」、development は「… dev」）、`APP_BUNDLE_ID`（iOS の Bundle ID と Android のパッケージ名）、`APP_SCHEME`（リンクで開く名前）、`APP_VERSION`（ストアに出す版。ビルド番号は EAS が自動で上げる）、`EAS_PROJECT_ID`。アイコン・起動画面は `apps/mobile/assets/app/`（墨のアイコン B-1）
- [ ] **ストアの掲載**：文・年齢区分・プライバシーの申告・審査メモの下書きは `docs/store/submission.md`。Google Play のアカウント削除 URL は `https://<本番のドメイン>/account/delete`。審査のログイン方法は B47（未決定）

## 3. RevenueCat
- [ ] プロジェクト作成、iOS / Android アプリ追加、ストア接続（App Store Connect API キー、Play サービスアカウント）
- [ ] 公開 SDK キー → `EXPO_PUBLIC_REVENUECAT_IOS_KEY` / `..._ANDROID_KEY`
- [ ] シークレット API キー → サーバーの `REVENUECAT_SECRET_API_KEY`
- [ ] Webhook：URL `https://<api>/api/v1/webhooks/revenuecat`、Authorization ヘッダー値をランダム生成し `REVENUECAT_WEBHOOK_AUTH` と同値に、sandbox イベントも送信
- [ ] app id を `REVENUECAT_APP_IDS` に設定
- [ ] **購入の復元時の挙動を「移管しない（元のユーザーに保持）」系の設定に**（正式名称は管理画面で確認、open-questions C3）

## 4. Stripe（Web 併売、テストモード）
- [ ] テストモードで Product / Price（JPY・税込）作成 → `skus.external_id`（provider=stripe, environment=sandbox）
- [ ] Webhook エンドポイント `https://<api>/api/v1/webhooks/stripe`：`checkout.session.completed`、`checkout.session.async_payment_succeeded`、`checkout.session.async_payment_failed`、`checkout.session.expired`、`charge.refunded`、`charge.dispute.closed`
- [ ] シークレット → `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`

## 4.5 決済の定期処理と運用（Phase1 スプリント4、ADR-0012）
- [ ] cron：`POST https://<api>/api/internal/billing-drain` を**毎分**、`Authorization: Bearer <CRON_SECRET>` 付きで呼ぶ（Vercel Cron など）。webhook の再処理と、取りこぼした Stripe 決済の照合を行う
- [ ] ログに `billing needs attention` が出たら管理画面「注文・返金」の決済通知を確認する（アラート設定を推奨）
- [ ] サポート担当に `support` ロールを付与（SQL、docs/local-dev.md）。権利を止める判断は `finance` が行う
- [ ] 返金は App Store Connect / Google Play Console / Stripe ダッシュボードで行う。管理画面からは返金しない（返金通知で権利が自動で止まる）

## 4.6 売上ダッシュボードと利用回数（Phase1 スプリント5、ADR-0013）
- [ ] `EVENTS_RATE_LIMIT_KEY`（ランダム 32 バイト、API のみ）。`POST /v1/events` のレート制限で IP を HMAC するための鍵。未設定なら `MEDIA_TICKET_SECRET` を使う
- [ ] 経理担当に `finance` ロールを付与（`/admin/sales` と CSV は finance / admin のみ）
- [ ] プライバシーポリシーに「作品ページの表示・試聴・再生の回数を日ごとの合計で記録（個人と結び付けない）」を含める（項目は `/legal/privacy` に掲載済み、本文は運営者が作成）

## 5. Supabase（dev / staging / prod を別プロジェクト）
- [ ] プロジェクト作成（リージョン：東京）、Auth：メール OTP 有効、OTP 期限・再送間隔、JWT 署名鍵は非対称（JWKS）
- [ ] スタッフ用 MFA（TOTP）有効化
- [ ] `supabase db push` で migrations 適用（dev から。**seed は dev のみ**）
- [ ] 接続文字列（サーバー用）→ `DATABASE_URL`、service role キー → `SUPABASE_SERVICE_ROLE_KEY`
- [ ] バックアップ：prod は PITR を有効化（Pro プラン以上）。復元演習は `docs/runbook.md`「バックアップと復元」の手順（`scripts/restore-drill.sh`）で、PITR から新しいプロジェクトに復元して行う

## 6. Cloudflare
- [ ] R2 バケット：`<env>-private`（非公開）、`<env>-public`（試聴・アートワークのみ、カスタムドメイン）
- [ ] Worker：`wrangler secret put MEDIA_TICKET_SECRET --env staging`（API と同じ値）
- [ ] R2 API トークン（CMS の署名付きアップロード・変換ジョブ用。対象 2 バケットの Object Read & Write のみ）→ `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`、`R2_BUCKET_PRIVATE` / `R2_BUCKET_PUBLIC`（サーバーと変換ジョブだけに設定）
- [ ] R2 の CORS（ブラウザから署名付き URL へ直接 PUT するため）：private バケットに `AllowedOrigins: [CMS のオリジン]`、`AllowedMethods: [PUT, GET, HEAD]`、`AllowedHeaders: [content-type, content-length]`。public バケットは GET / HEAD のみ
- [ ] public バケットはカスタムドメイン（例 `media-preview.<domain>`）で公開し `PREVIEW_BASE_URL` に設定。private バケットは公開アクセスを無効のまま
- [ ] 変換ジョブ（`jobs/transcode` の `worker`）の実行環境：ffmpeg が使えるコンテナ。`DATABASE_URL` と R2 の値のみ渡す（4 GiB のマスターを扱えるディスク）

## 6.5 運営 CMS（Phase1 スプリント2）
- [ ] Supabase Auth で **MFA（TOTP）を有効化**（管理画面は aal2 必須）
- [ ] 最初の管理者を SQL で付与（docs/local-dev.md「運営 CMS」）。以降の付与も当面 SQL（監査ログに残らないため、付与した記録を別途残す）
- [ ] 公開は「承認者と公開者を別の人にする」が既定。1 人で運用する期間がある場合は判断を記録する（`CMS_SINGLE_APPROVER` は prod では無効）
- [ ] 実在タレントの音源・画像のアップロードは契約・成人確認の完了後、運営者承認を得てから行う
- [ ] 契約が終了したら：アプリ・Web の新規販売は自動で止まる。App Store Connect / Google Play Console の該当商品も販売を止める。既購入者への提供が契約で認められていない場合は、根拠を確認してトラックごとに「購入者の再生を停止」する（管理画面のダッシュボードに一覧が出る）

## 7. 秘密値の生成例
```bash
head -c 32 /dev/urandom | base64        # MEDIA_TICKET_SECRET, LICENSE_SIGNING_KEY, CRON_SECRET, EVENTS_RATE_LIMIT_KEY
# LICENSE_PUBLIC_KEY は packages/domain の publicKeyFromSecret() で導出
```

## 8. 監視（リリースゲート、ADR-0014）
- [ ] 外形監視サービス（UptimeRobot・Better Stack など）で `GET https://<web>/api/health` を 1 分ごと
- [ ] `GET https://<web>/api/internal/ops-status` を 5 分ごと、ヘッダー `Authorization: Bearer <CRON_SECRET>`。503 で通知（電話・チャット）
- [ ] 通知先（担当者・時間帯）を決めて `docs/runbook.md` に書く
- [ ] ログの保存先と `billing needs attention` の通知

> Phase2（§9〜§13）の機能を有効にする順番・前提・OFF に戻したときの影響は、1 枚にまとめた `docs/phase2-enable.md` を先に読んでください。

## 9. 長尺（睡眠）作品（Phase2 スプリント1、ADR-0015）
- [ ] 価格帯を決める（B3）。App Store / Google Play の価格ポイントと合わせ、ストア側で商品を先に作る
- [ ] 実機（iOS・Android）で 120 分作品を確認（verification.md C23）：再生・チャプターの頭出し・スリープタイマー・約 232MB のダウンロード・オフライン再生・画面オフでの連続再生
- [ ] 実 R2 へ 3GB 級の WAV マスターをアップロード（C24）。回線が遅い場合は FLAC（約半分）を案内
- [ ] 上の 2 点が通ってから、Web（Vercel）とサーバーの環境変数に `FEATURE_SLEEP_SHELF=true` を設定。未設定（既定）のままだと CMS で長尺作品は公開できず、公開条件に「長尺の販売が有効」が未達として出る
- [ ] 公開前の作品ページで「内訳」の表示（例：セリフ 約16分・ASMR音 約18分・環境音 約2時間26分）が収録内容と合っているか、制作担当と確認

## 10. プレイリスト（Phase2 スプリント2、ADR-0016）
- [ ] 実機（iOS・Android）でプレイリストの連続再生を確認（verification.md C25）：画面ロック・背景のまま次の曲へ進む、機内モードでダウンロード済みの曲だけ続けて再生、VoiceOver / TalkBack で並べ替え
- [ ] ストアの申告（App Privacy / データセーフティ）に「その他のユーザーコンテンツ（プレイリスト名）」を加えるか確認（`docs/store-checklist.md`）
- [ ] 確認後、Web（Vercel）の環境変数に `FEATURE_PLAYLISTS=true` を設定。アプリの更新は不要（アプリはサーバーの応答で入口を出し分ける）

## 11. 支払レポートの照合（Phase2 P2-4、ADR-0017）
毎月、精算を確定する前に、経理（finance）が管理画面の「支払レポート照合」で各社のレポートを取り込む。レポートだけで権利が付いたり止まったりはしない。
- [ ] **Stripe**：ダッシュボードの「レポート」→「入金の照合（Payout reconciliation）」→「項目別（Itemized）」を CSV でダウンロード。列の選択で `balance_transaction_id`・`created_utc`・`currency`・`gross`・`fee`・`net`・`reporting_category`・`payment_intent_id` を含める（足りないと取り込み時に足りない列名が出る）
- [ ] **Google Play**：Play Console の「ダウンロード レポート」→「財務」→「収益（Earnings）」の月の ZIP を展開した CSV
- [ ] **App Store**：App Store Connect の「支払いと財務レポート」→ 日本（JPY）の財務レポート（`.txt`、タブ区切り）
- [ ] 取り込み後、「照合の結果」を確認する
  - 「返金が反映されていない」→「注文を要確認にする」→ 注文画面で権利を止めるか判断（revoke は finance / admin）
  - 「注文がレポートにない」→ 翌月のレポートに載る場合がある。続く場合は「決済会社に再確認」
  - 「注文が見つからない」「金額・件数が違う」→ 注文検索と決済通知の履歴で原因を調べ、問題なければ「確認済みにする」（理由を残す）
- [ ] ロイヤリティ精算の画面で「手数料：… 実額 n / m 件」を確認してから確定する。返金が売上を上回ったタレントは支払 0 になり、確定時に翌月へ繰り越される。手動の調整は理由を必ず書く
- [ ] 初回は実物のレポートで照合が正しく動くか確認する（verification.md C26）。合わない列や符号があれば開発に連絡
- [ ] App Store の Partner Share・Google の Tax 行の消費税の扱いを税理士に確認（B15）。それまでは「顧客価格 − 受取額」を手数料として扱う

## 12. 写真集（PREMIUM、Phase2 P2-5、ADR-0018／写真集のみ、P2-6、ADR-0020）
写真集は `FEATURE_PHOTOBOOK_VIEWER=true`（値は `true` のときだけ有効）にするまで、ストア・アプリ・API のどこにも出ない。管理画面で準備はできるが公開はできない。
- [ ] **デプロイの順番**：メディアのチケットに写真の種類（`pur: photo`、キーは `photos/`）が加わった。写真のチケットは新しい **メディア Worker（`workers/media`）でしか開けない**ので、Worker を先に更新してから API（Web）を出す。音声のチケットの形は変わらないため、どちらの順番でも音声の再生は止まらない
- [ ] **変換ジョブ**：`jobs/transcode` を更新して再起動（写真の変換に sharp を使う。追加の OS パッケージは不要）。写真集の購入者ごとの透かし入りコピーもこのジョブが作る（ADR-0021）ので、写真集を売る間は常に動かしておく
- [ ] **migration**：`20261221000100_photobooks.sql` を適用。写真集のみ（音声なし）も売る場合は `20261224000100_photobook_only.sql` も適用。続けて `20261225000100_photobook_marks.sql`（購入者ごとの透かし、ADR-0021）を適用
- [ ] **透かし（ADR-0021）**：購入者が見る写真は、その人の注文の購入コード（ランダムな 8 文字、名前などは入らない）を目に見えない形で書き込んだコピー（長辺 2560px）。流出した写真を見つけたら `pnpm --filter @mimii/transcode mark-read <写真>` でコードを読み、管理画面「注文・返金」で `K7Q2-M9XD` の形で検索する（手順は `docs/runbook.md`）。コピーは 1 冊 60 枚で 1 注文 30〜60MB の保存（返金・退会で削除）。見え方・読み取りは実物の写真で確認してから販売する（C32）
- [ ] **写真集のみ（ADR-0020）**：CMS で種類「写真集のみ（音声なし）」を選ぶ。音声は付けられない。価格は作品ごとに決め（タレントごとに違ってよい）、ストアの SKU（価格点）と Stripe の価格 ID も作品ごとに作る。分配はキャストの契約の率（所属タレントは事務所との契約）がそのまま使われる。閲覧できるのは支払いが確認された注文の購入者だけ（全額返金・取り消しで閉じる）。審査は C28 に加えて C31（B26）
- [ ] **写真の権利**：作品ごとに管理者が「写真の権利」に権利者・契約書の参照・期間・契約終了後の閲覧可否を登録（契約書そのものは文書管理側。DB には参照だけ）。権利が切れると新規の販売は自動で止まる。購入者の閲覧を止めるかは契約を見て写真ごとに「掲載停止」で判断
- [ ] **写真の確認**：契約済みの素材だけを登録する。露出度の高い写真は審査の前に別途確認（store-checklist、verification.md C28）。写真の説明文（読み上げ用）は全写真に必須
- [ ] **R2**：マスター（`photo-masters/`）と閲覧用（`photos/`）は private バケット、見本（`artwork/photobooks/`）だけが public バケットに置かれる。バケットの設定変更は不要
- [ ] 実機での確認（verification.md C27）が済んでから `FEATURE_PHOTOBOOK_VIEWER=true` にする。価格（2,480〜4,400 円、B3）の価格帯は先に決めておき、**PREMIUM の商品をストアで販売可能にするのは ON にする時**（OFF の間はアプリ・Web とも売らないため）

## 13. 推しの新作のお知らせ（Phase2 P2-3、ADR-0019）
お知らせは `FEATURE_NOTIFICATIONS=true`（値は `true` のときだけ有効）にするまで、アプリに入口が出ず、何も送らない。OFF の間に公開した作品は、後で ON にしても送らない。
- [ ] **migration**：`20261222000100_notifications.sql` と、その後の `20261223000100_phase2_review.sql`（Phase2 のまとめの修正）を適用
- [ ] **Expo / EAS**：EAS のプロジェクトを作り、その ID をアプリのビルド時の環境変数 `EAS_PROJECT_ID` に入れる（秘密ではない）。iOS は APNs のキー、Android は FCM（Firebase）のサービスアカウントを EAS の認証情報に登録する（`eas credentials`）。これが無いと端末はトークンを取れず、設定画面に「この端末ではお知らせを受け取れません」と出る
- [ ] **サーバーの環境変数**：`PUSH_SENDER=expo`、`EXPO_ACCESS_TOKEN`（Expo のアクセストークン。**サーバーのみ**、`EXPO_PUBLIC_*` に入れない。Expo 側で「強化セキュリティ」を有効にすると必須）。`PUSH_SENDER=log` は開発用で、本番では起動を拒否する
- [ ] **cron**：`POST https://<api>/api/internal/notifications-run` を **5 分ごと**、`Authorization: Bearer <CRON_SECRET>` 付きで呼ぶ。フラグ OFF の間も呼んでよい（送らずに記録だけ片付ける）
- [ ] **監視**：ops-status の `notify_backlog`（cron が止まっている）・`notify_failed`（送信の失敗）は ticket。対応は `docs/runbook.md`
- [ ] **プライバシー**：プライバシーポリシーに、お知らせの送信に Expo・Apple・Google を使うこと、作品名を出す設定のときは作品名・キャスト名が通ることを追記（B25）。ストアの申告は store-checklist の下書きを確認（B24）
- [ ] 実機での送受信の確認（verification.md C29）が済んでから `FEATURE_NOTIFICATIONS=true` にする

## 14. グッズ・くじ（ショップ、ADR-0031）
`FEATURE_SHOP_GOODS`・`FEATURE_SHOP_LOTTERY`・`FEATURE_SHOP_LOTTERY_IN_APP`（値は `true` のときだけ有効）にするまで、ストア・アプリ・API のどこにも出ない。管理画面「ショップ」で準備はできる。
- [ ] **migration**：`20261231000100_shop.sql` を適用
- [ ] **Stripe**：追加の設定は不要（金額はサーバーの値を `price_data` で渡す）。既存の Webhook の宛先に、ショップの決済・返金・チャージバックも届く。日本の住所・電話番号の入力は決済画面で自動で出る
- [ ] **cron**：既存の `POST /api/internal/billing-drain`（5 分ごと）が、期限切れの確保の戻し、古い決済画面の確認、お届け先の削除（発送・取消から 180 日）も行う。止まると在庫が戻らない
- [ ] **くじ（デジタル特典）のアプリ内課金**：App Store Connect と Google Play Console で**消耗型**の商品（例：1 回・10 回）を作り、価格をくじの 1 回の価格 × 回数に合わせる。RevenueCat にも登録。管理画面のくじの「アプリ内課金の商品」で商品 ID と回数を登録（admin）。作品の SKU と同じ ID は使えない
- [ ] **デジタル特典の賞**：くじの関連作品の「購入特典」で特典を登録し、「くじ専用」にしてから審査する（作品の購入者には配られない）。くじの賞でその特典を選ぶ
- [ ] **公開**：商品画像の審査、送料・発送目安（物品）、くじのルール・注意事項、賞が揃うと、管理者が「公開する」。**公開後は価格・種類・販売開始・賞の内容と数は変えられない**
- [ ] **発送**：管理画面「ショップ」→「発送管理」（support / finance）。宛先はタブ区切りでコピーできる。発送したら「発送済みにする」（追跡番号はメモ欄に）。`要確認`（在庫切れ後の支払い・金額の不一致）の注文は連絡と返金を判断する
- [ ] **規約**：フラグを ON にすると規約・特商法・プライバシーポリシーにショップの条項が出る（下書き。配送事業者・返送の扱いが【運営者確認待ち】）。専門家の確認（B37）
- [ ] Stripe テストモード（C40）・アプリ内課金の sandbox（C41）の確認の後に `FEATURE_SHOP_GOODS` / `FEATURE_SHOP_LOTTERY`。アプリでくじを出す `FEATURE_SHOP_LOTTERY_IN_APP` はストア審査（C42）が通ってから

## 15. デジタル作品のプレゼント（ADR-0032）
`FEATURE_GIFTS`（`true` のときだけ有効）にするまで、Web・API のどこにも出ない（アプリには常に出さない）。
- [ ] **migration**：`20261231001000_gifts.sql` を適用
- [ ] **秘密値**：`GIFT_LINK_SECRET`（`head -c 32 /dev/urandom | base64`、サーバーだけ）。フラグが ON で未設定・短すぎると API がエラーになる。**変えると出したリンクがすべて使えなくなる**
- [ ] **アプリで見る**（任意）：`APPLE_APP_STORE_ID`（数字。iOS の Smart App Banner）、`APP_STORE_URL`・`PLAY_STORE_URL`（https）、`ANDROID_PACKAGE`（例 `jp.example.app`）、`APP_SCHEME`（アプリの scheme）。未設定ならそのボタンを出さない
- [ ] **Stripe**：追加の設定は不要（プレゼントの決済画面はカードだけ）
- [ ] **取り消しの返金**：贈った人がプレゼントを取り消すと、注文が「要確認」（メモ `gift canceled before it was received`）になる。管理画面の注文から Stripe で返金する（返金の webhook で注文が返金済みになる）
- [ ] **規約**：フラグを ON にすると規約・特商法・プライバシーポリシーにプレゼントの条項が出る（下書き）。資金決済法と規約の専門家の確認（B45）
- [ ] **お知らせ**：受け取られた・戻ってきたときのアプリのお知らせは `FEATURE_NOTIFICATIONS` も ON のときだけ（設定は推しの新作のお知らせと共通。C56）
- [ ] Stripe テストモード（C53）と LINE の確認（C50・C54）の後に `FEATURE_GIFTS`

## 16. ご注文のお知らせメール（ADR-0033）
`FEATURE_EMAIL_NOTICES`（`true` のときだけ有効）にするまで送らない。送るのは発送（ショップ）とプレゼントの受け取り・戻り（プレゼント）だけ。アプリのお知らせが届いた人には送らない。
- [ ] **migration**：`20261231001200_email_notices.sql` を適用
- [ ] **送信事業者**：契約（B46）。差出人のドメインを事業者で確認し、DNS に SPF・DKIM（・DMARC）を入れる
- [ ] **サーバーの環境変数**：`EMAIL_SENDER=resend`、`RESEND_API_KEY`（**サーバーのみ**、`EXPO_PUBLIC_*` に入れない）、`EMAIL_FROM`（例 `memimi <no-reply@mail.example.com>`）、`WEB_BASE_URL`（本文のリンクに使う https の Web のアドレス）。`EMAIL_SENDER=log` は開発用で、本番では拒否する
- [ ] **cron**：`POST https://<api>/api/internal/email-run` を **5 分ごと**、`Authorization: Bearer <CRON_SECRET>` 付きで呼ぶ。フラグ OFF の間も呼んでよい（送らずに片付ける）
- [ ] テスト用の鍵で実際に届くこと・迷惑メールに入らないことを確認（C57）してから `FEATURE_EMAIL_NOTICES`

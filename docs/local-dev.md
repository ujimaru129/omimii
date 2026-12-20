# ローカル起動・テスト手順

## 前提
Node 22.19+（`.nvmrc`）、pnpm 10.28、PostgreSQL 16 クライアント（psql）、FFmpeg 6+。
Supabase local を使う場合は Docker と Supabase CLI。

```bash
pnpm install
```

## DB
### A. 素の PostgreSQL 16（Docker 不要、CI と同じ）
```bash
# 例: ポート 54322 で trust 認証の Postgres を起動しておく
TEST_DATABASE_ADMIN_URL=postgresql://postgres@127.0.0.1:54322/postgres pnpm db:reset   # mimii_test を再作成
```
### B. Supabase local（推奨・未検証：ADR-0006）
```bash
supabase init   # 初回のみ。生成された config.toml の [db] major_version を確認
supabase start
supabase db reset          # supabase/migrations と supabase/seed.sql を適用
SHIM=0 TEST_DATABASE_ADMIN_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm test:integration
```

## チェック一式
```bash
pnpm lint && pnpm typecheck && pnpm test
```
| パッケージ | 内容 |
|---|---|
| packages/domain | 単体（チケット・Range・タイマー・ライセンス・契約） |
| packages/server | 結合（DB 関数・API ハンドラ、QA T01–T14, T19–T26 の一部） |
| workers/media | Worker ハンドラ（206/416/ETag/CORS/期限） |
| jobs/transcode | FFmpeg（QC・変換・試聴） |

## 合成テスト音源（Phase0）
```bash
cd jobs/transcode
pnpm tone 600 /tmp/t10.wav && pnpm process /tmp/t10.wav poc-600s 1
pnpm tone 10800 /tmp/t180.wav && pnpm process /tmp/t180.wav poc-10800s 1   # マスター約3.1GB
# プレビューモードの 120 分の作品用（A33。無いときは 10 分の音で代わりに鳴る）
mkdir -p out/delivery/poc-7200s/v1 && ffmpeg -i out/delivery/poc-10800s/v1/audio.m4a -t 7200 -c copy -movflags +faststart out/delivery/poc-7200s/v1/audio.m4a
# 出力: jobs/transcode/out/{delivery,previews}/<id>/v1/
```

## メディア Worker
```bash
cd workers/media
echo "MEDIA_TICKET_SECRET=\"$(head -c 32 /dev/urandom | base64)\"" > .dev.vars
pnpm exec wrangler r2 object put mimii-dev-private/delivery/poc-600s/v1/audio.m4a --file ../../jobs/transcode/out/delivery/poc-600s/v1/audio.m4a --local
WRANGLER_SEND_METRICS=false pnpm exec wrangler dev --local --port 8787
# 別端末
MEDIA_TICKET_SECRET=<同じ値> OBJECT_KEY=delivery/poc-600s/v1/audio.m4a DURATION_S=600 pnpm poc:check
```
実機から使う場合は `--ip 0.0.0.0`、または `pnpm dev:local`（Node、ファイル直読み）。

## API（Next.js）
`apps/web/.env.local` に `.env.example` の値を設定し `pnpm --filter @mimii/web dev`。
ルート：`/api/v1/catalog`、`/api/v1/casts`、`/api/v1/casts/:slug`、`/api/v1/library`、`/api/v1/follows`、`/api/v1/follows/:castId`、`/api/v1/products/:idOrSlug`、`/api/v1/media/ticket`、`/api/v1/media/license`、`/api/v1/progress/:trackId`、`/api/v1/billing/sync`、`/api/v1/checkout`、`/api/v1/orders/:id`、`/api/v1/webhooks/{revenuecat,stripe}`、`/api/v1/account`、`/api/v1/admin/*`（運営 CMS、docs/api/API.v1.md）、`/api/internal/billing-drain`。

## 運営 CMS（`/admin`）
音源アップロード → 変換 → QC → 公開までをローカルだけで通す手順。R2 の代わりにディスクを使う（`STORAGE_DRIVER=local` は `APP_ENV=dev` 以外では起動時に拒否される）。

```bash
# apps/web/.env.local に追加（値は例）
STORAGE_DRIVER=local
STORAGE_LOCAL_ROOT=/tmp/mimii-storage
STORAGE_LOCAL_BASE_URL=http://127.0.0.1:3000/api/dev/storage
STORAGE_LOCAL_SECRET=<head -c 32 /dev/urandom | base64>
PREVIEW_BASE_URL=http://127.0.0.1:3000/api/dev/storage/public   # 審査済み試聴・画像の公開 URL
CMS_SINGLE_APPROVER=1     # 1 人で承認と公開をする場合のみ（prod では無視）
```

1. 最初の管理者を SQL で付与する（権限管理画面はまだない。付与は service role の接続で行う）
   ```sql
   insert into public.staff_roles(user_id, role) values ('<auth.users.id>', 'admin');
   ```
2. `pnpm --filter @mimii/web dev` → `/admin` にログイン。初回は TOTP（認証アプリ）の登録を求められる。MFA（aal2）でないと API はすべて 403
3. 変換ジョブ：別端末で同じ環境変数（`DATABASE_URL` と `STORAGE_*`）を読み込み、`pnpm --filter @mimii/transcode worker`。ジョブを取り出して検査（48kHz/24bit/ステレオ・SHA-256 照合）→ 配信用 AAC → 試聴（30〜90 秒）を作る。ffmpeg が必要
4. 画面の流れ：キャスト作成 → 画像を審査 → 契約（admin / finance）→ キャストを公開 → トラック作成 → WAV または FLAC（48kHz / 24bit / ステレオ）をアップロード（ブラウザから直接 PUT、ハッシュはブラウザで計算）→ 変換完了後に「聴いて確認」→ QC 合格（試聴は合格時に public へコピー）→ ジャケット審査 → 作品作成・収録トラック → SKU 登録・有効化 → 別の担当者が承認 → 公開
5. ロイヤリティ精算：`/admin/royalties`（finance / admin）。dev は sandbox の注文で計算する。事務所と担当者は `/admin/payees`、料率・期間・支払先はキャストの契約欄で登録する（ADR-0011）
6. 注文・返金：`/admin/orders`（support / finance / admin）。サポート担当は `role = 'support'` で付与する。照合ジョブは `curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://127.0.0.1:3000/api/internal/billing-drain` で手動実行できる（ADR-0012）
7. 売上：`/admin/sales`（finance / admin）。dev は sandbox の注文と、ローカルで操作した作品ページ・試聴・再生の回数（`analytics_daily`）を集計する。ブラウザの「トラッキング拒否」（GPC / DNT）が有効だと回数は送られない（ADR-0013）
8. 監視と復元演習：`curl http://127.0.0.1:3000/api/health`、`curl -H "Authorization: Bearer $CRON_SECRET" http://127.0.0.1:3000/api/internal/ops-status`。復元演習は `SOURCE_URL=postgresql://postgres@127.0.0.1:54322/mimii_dev bash scripts/restore-drill.sh`（`restore_drill_*` を作って確認後に削除。ADR-0014）

`/api/dev/storage/*` はローカル保存の配信用（private は署名付き URL のみ、public は誰でも）。`STORAGE_DRIVER=local` かつ `APP_ENV=dev` の時だけ動き、それ以外は 404。

## Web ストア（購入導線）
`/`（ホーム）→ `/products/:slug`（試聴・購入ボタン）→ `/login`（メール OTP）→ `/purchase/:slug`（最終確認）→ Stripe Checkout → `/purchase/confirming?order=…`（注文状態をポーリング）→ `/library`（ブラウザで再生）。`/account`、`/legal/:doc`。
Web のログインには `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`（公開値）が必要。Stripe は test モードのキーのみで確認する（本番課金は運営者承認まで行わない）。

## モバイル（development build）
Expo Go では課金・背景再生を検証できない。
```bash
cd apps/mobile
cp ../../.env.example .env   # EXPO_PUBLIC_* のみ設定
pnpm exec expo prebuild && pnpm ios   # または pnpm android（実機接続）
# あるいは EAS Build の development プロファイル
```

### プレビューモード（音源・認証・決済なしで全画面を確認）
開発ビルドまたは Web でだけ有効（`__DEV__` と `EXPO_PUBLIC_PREVIEW=1` の両方が必要。リリースビルドでは無効）。サンプルカタログ、ログイン（任意のメール＋コード `123456`）、購入結果の切り替え（成功／反映遅延／保留／キャンセル／失敗）、ダウンロードの模擬進捗を端末内メモリで再現する。画面上部に常に「プレビューモード」帯を出す。
```bash
# 合成音源（上の「合成テスト音源」）を Range 対応の静的サーバーで配信する（シーク・続きから再生に必要）
node scripts/dev/serve-media.mjs jobs/transcode/out 8090   # python -m http.server は Range 非対応でシークできない
cd apps/mobile
EXPO_PUBLIC_PREVIEW=1 EXPO_PUBLIC_PREVIEW_MEDIA_URL=http://127.0.0.1:8090 npx expo start --web
```
- くじの「生年月の登録」画面：`new` で始まるメールアドレス（例 new@example.com）でログインすると、生年月が未登録の状態から始まる（それ以外は登録済みの大人）
- 画面のスクリーンショット：`docs/phase1/screens/mobile/`（Web 表示 390×844。実機の見た目とは細部が異なる）
- 見本アプリ（ADR-0044）：`APP_VARIANT=sample EXPO_PUBLIC_SAMPLE_BUILD=1 npx expo start --web` で、同梱の試験音と見本の写真集（見開き入り）を使うプレビューになる（音源の配信サーバーは要らない）。スマホ用の APK は `npx eas build --profile sample --platform android`（`docs/store/sample-app.md`）
- `expo start` が `expo-env.d.ts` を消すことがある。消えたら `git checkout apps/mobile/expo-env.d.ts`

### 画面構成
- タブ：ホーム（H01、続きから聴く）／探す（H02）／推し（F01）／ライブラリ（L01、再生・DL）／マイページ（M01）。タブの上にミニプレイヤー
- キャスト（C01）、商品詳細（P01、購入済みトラックの再生）、プレイヤー（L02）、購入確認（B01/B02）、ダウンロード管理（L03）、ログイン（A01、メール OTP）、退会（再認証つき）、規約類（本文は運営者確認待ち）
- ログインには `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` が必要（Supabase local なら `supabase status` の API URL と anon key）。セッションは expo-secure-store（Keychain / Keystore）に保存
- Phase0 PoC 画面は開発ビルドのマイページ下部から開ける（`/poc`）
- コンパイル確認だけなら：`EXPO_OFFLINE=1 npx expo export --platform ios --output-dir /tmp/expo-export`（実機での表示確認の代わりにはならない）

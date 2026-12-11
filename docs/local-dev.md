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
ルート：`/api/v1/catalog`、`/api/v1/casts`、`/api/v1/casts/:slug`、`/api/v1/library`、`/api/v1/follows`、`/api/v1/follows/:castId`、`/api/v1/products/:idOrSlug`、`/api/v1/media/ticket`、`/api/v1/media/license`、`/api/v1/progress/:trackId`、`/api/v1/billing/sync`、`/api/v1/checkout`、`/api/v1/webhooks/{revenuecat,stripe}`、`/api/v1/account`、`/api/v1/admin/products/:id/publish`、`/api/internal/billing-drain`。

## モバイル（development build）
Expo Go では課金・背景再生を検証できない。
```bash
cd apps/mobile
cp ../../.env.example .env   # EXPO_PUBLIC_* のみ設定
pnpm exec expo prebuild && pnpm ios   # または pnpm android（実機接続）
# あるいは EAS Build の development プロファイル
```

### 画面構成（Phase1 スプリント1）
- タブ：ホーム（H01）／探す（H02）／推し（F01）／ライブラリ（L01）／マイページ（M01）。キャスト（C01）、商品詳細（P01）、ログイン（A01、メール OTP）
- ログインには `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` が必要（Supabase local なら `supabase status` の API URL と anon key）。セッションは expo-secure-store（Keychain / Keystore）に保存
- Phase0 PoC 画面は開発ビルドのマイページ下部から開ける（`/poc`）
- コンパイル確認だけなら：`EXPO_OFFLINE=1 npx expo export --platform ios --output-dir /tmp/expo-export`（実機での表示確認の代わりにはならない）

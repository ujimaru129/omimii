# memimi（メミミ）— 音声・写真集プラットフォーム

出演者起点で 10 分単位の音声作品を買い切りで販売・再生するプラットフォームのモノレポ。
表示名は設定値（`BRAND_NAME` / `BRAND_NAME_KANA`）で、DB や SKU には埋め込んでいない。リポジトリ・パッケージ名（`@mimii/*`）・インフラ名の `mimii` は内部コードネームとして据え置く。仕様の原本は `docs/spec/`（開発キット v0.1）。

## 現在地：Phase0（技術検証）
| 領域 | 状態 |
|---|---|
| DB（migrations / seed / 権限） | 実装・PostgreSQL 16 で結合テスト済み。Supabase 実環境は未検証 |
| 購入権利（webhook inbox / 照合 / 返金 / 順不同） | 実装・テスト済み。RevenueCat の実ペイロードは未検証 |
| メディア配信（チケット / Range Worker） | 実装・テスト済み。workerd ローカルで 10 分・180 分音源を検証 |
| 変換ジョブ（QC / AAC / 試聴） | 実装・テスト済み（合成トーン） |
| モバイル PoC（背景再生 / タイマー / 課金） | コードのみ。**実機未検証** |
| Web ストア・CMS・ライブラリ UI | Phase1（未着手） |

詳細：`docs/phase0/verification.md`（検証記録）、`docs/open-questions.md`（矛盾・未確定）、`docs/adr/`（設計判断）。

## 構成
```
apps/mobile      Expo SDK 58 development build（Phase0 PoC 画面）
apps/web         Next.js 16：/api/v1/* ルート（ロジックは packages/server）
packages/domain  共有型・Zod 契約・チケット・Range・タイマー・ライセンス
packages/server  API ハンドラ・課金照合・DB アクセス
workers/media    Cloudflare Worker（署名チケット＋R2 Range 配信）
jobs/transcode   FFmpeg（QC・配信用 AAC・試聴）
supabase/        migrations / seed / テスト用 shim
docs/            ADR・手順書・チェックリスト・仕様原本
```

## すぐ動かす
```bash
pnpm install
pnpm db:reset            # 要 PostgreSQL（docs/local-dev.md）
pnpm lint && pnpm typecheck && pnpm test
```
手順詳細：`docs/local-dev.md`。運営者作業：`docs/operator-setup.md`。審査前：`docs/store-checklist.md`。

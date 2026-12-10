# ADR-0001 リポジトリ構成とバージョン固定

- 状態: 採用（2026-12-10）
- 確認方法: npm レジストリのメタデータと各パッケージ同梱ファイル。公式ドキュメントサイトはネットワーク制限で参照不可（open-questions C5）

## 決定
pnpm workspace（pnpm 10.28.0 / Node 22.x）。TypeScript strict（`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`）。

| パス | 役割 |
|---|---|
| `packages/domain` | 共有型・Zod 契約・メディアチケット・Range・タイマー・オフラインライセンス（純粋関数） |
| `packages/server` | API ロジック（Web 標準 Request→Response）。DB/Stripe/RevenueCat アダプタ |
| `apps/web` | Next.js：API ルート（`/api/v1/*`）。ストアフロント/CMS は Phase1 |
| `apps/mobile` | Expo development build（Phase0 PoC 画面） |
| `workers/media` | Cloudflare Worker：署名チケット検証＋R2 Range 配信 |
| `jobs/transcode` | FFmpeg：QC・配信用 AAC・試聴生成 |
| `supabase/` | migrations / seed / テスト用 shim |

## 固定バージョン（2026-12-10 時点）
| 対象 | 版 | 根拠 |
|---|---|---|
| expo | 58.1.2 | npm latest |
| react-native / react | 0.88.2 / 19.3.0 | `expo@58.1.2` 同梱 bundledNativeModules.json、`expo-template-blank-typescript@sdk-58` |
| expo-audio / expo-router | ~58.0.12 / ~58.0.35 | 同上 |
| react-native-purchases | 12.1.0 | peer `react-native >= 0.88.0` を満たす |
| next | 16.5.1 | peer react ^19 |
| typescript | 6.0.3 | typescript-eslint 8.75 が `<6.1.0` を要求するため 7.x は不採用 |
| vitest / eslint | 5.1.2 / 10.16.0 | — |
| pg / jose / stripe / zod | 8.23.1 / 6.3.1 / 23.3.0 / 4.6.7 | — |
| wrangler / workers-types | 4.173.0 / 5.20261209.1 | — |
| PostgreSQL（テスト） | 16 | Supabase の現行メジャーに合わせる（Supabase 側の版は運営者が確認） |

`@react-native/metro-config` は peer 自動解決で 0.89.0 が入るため、mobile の devDependencies で 0.88.2 に固定。

## 結果
- 依存更新は Expo SDK 単位で行い、`expo install --check` をネットワークが許可された環境で実行する（未実施）。
- Supabase CLI は npm 版 3.6.0 が存在するが、Docker 不在のためローカルスタックは未起動（ADR-0006）。

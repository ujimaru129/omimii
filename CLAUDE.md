# Claude Code 作業ルール（このリポジトリ）

仕様原本は `docs/spec/`（キットの CLAUDE.md は `docs/spec/CLAUDE.kit.md`）。判断は `docs/adr/`、未確定事項は `docs/open-questions.md` に記録する。

## コマンド
- `pnpm lint && pnpm typecheck && pnpm test` を変更ごとに実行（DB テストは `TEST_DATABASE_ADMIN_URL` の Postgres が必要）
- `pnpm db:reset`：migrations + seed をテスト DB に適用

## 厳守（キットより）
- grant を作るのは `apply_verified_purchase()` のみ。呼ぶのは署名/認証済み webhook＋プロバイダ API 照合、または認証ユーザーの billing/sync だけ。クライアントの購入主張では作らない（例外として、サーバーが発行し DB で照合したダウンロードカードの引き換え `redeem_card()` からも呼ぶ。ADR-0040）
- 返金・順不同・重複イベントは必ずテストを書く。返金済み注文を復活させない
- グッズ・くじ（ADR-0031）の支払いを記録し在庫を確定・抽選するのは `apply_verified_shop_payment()` のみ（呼ぶ条件は `apply_verified_purchase()` と同じ）。金額はサーバーの値だけ。アプリのデジタル賞のくじはアプリ内課金だけ（アプリから Web 決済へ誘導しない）
- service role / Stripe secret / R2 / RevenueCat secret はサーバーのみ。`EXPO_PUBLIC_*` に秘密を入れない
- テーブル・関数は anon/authenticated に GRANT しない（RLS default deny）。新しい関数も `20261210000900_security.sql` の既定権限で service_role のみ
- フル音源は private バケットのみ。試聴は独立短尺ファイル。音声を AI 学習・複製に使わない
- 実装できない SDK 機能を成功扱いにしない。未検証事項は ADR と verification.md に明記
- 本番課金・本番デプロイ・実データアップロードは運営者承認まで行わない
- 外部決済誘導・月額・写真集ビューア・事務所ポータルは Phase1 対象外。機能フラグは既定 OFF
- ブランド名（現行 memimi / メミミ）を DB・SKU・コードに埋め込まない（`BRAND_NAME` / `BRAND_NAME_KANA` / `SKU_PREFIX`）。`@mimii/*` は内部コードネーム

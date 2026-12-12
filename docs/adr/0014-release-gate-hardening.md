# ADR-0014 リリースゲートの準備：通信の期限・CSP・監視・復元演習・アクセシビリティ

- 状態: 採用（2026-12-17）
- 関連: QA.md「リリースゲート」、ADR-0012（決済の運用）、ADR-0013（売上・匿名の回数）

## 背景
QA.md の Phase1 スプリント 1〜5 は完了。公開の条件（リリースゲート）は「全 P0 テスト合格、重大脆弱性なし、実機両 OS、決済照合、バックアップ復元、監視、問い合わせ／返金フロー」。このうち実機・実ストア・本番環境を必要としない部分を先に仕上げる。

## 決定
1. **通信には必ず期限を付ける**（T27 低速通信）。アプリ・Web の API 呼び出しは 20 秒（CSV のダウンロードは 60 秒）で打ち切り、「通信に時間がかかっています。電波の良い場所で再試行してください。」を表示する（`fetchWithTimeout`、domain）。サーバーから外部への呼び出しも上限を付ける：RevenueCat 10 秒、Stripe SDK 15 秒（再試行 2 回）、Supabase Auth の利用者削除 10 秒。応答しない相手は 503 `unavailable` になり、照合 cron が次の回で再試行する。
2. **ダウンロード前の判定を純粋関数にしてテストする**（`downloadPreflight`）。オフライン・Wi-Fi のみ設定・空き容量（必要量＋200MB）。自動の更新は黙って延期、利用者が押したものは理由を表示、容量不足は自動でも表示（空けられるのは利用者だけ）。既存のダウンロードは失敗しても残す（スプリント3から）。
3. **Web の全ページにセキュリティヘッダー**（`securityHeaders`、domain、`next.config.ts`）。
   - CSP：`default-src 'self'`、`object-src 'none'`、`base-uri 'self'`、`frame-ancestors 'none'`、`form-action 'self' https://checkout.stripe.com`、通信先は自サイト・Supabase Auth・試聴／配信の配信元・R2 だけ。https で配信する時は `upgrade-insecure-requests` と HSTS（2 年）。
   - `script-src` は `'unsafe-inline'` を残す（Next.js App Router がインラインの起動スクリプトを出すため）。nonce 方式はページを毎回サーバーで作る必要があり、カタログのキャッシュと両立させる設計が要るので後回し（残課題）。`'unsafe-eval'` は許可しない。zod が eval の可否を調べる処理が CSP 違反として記録されるため、zod は `jitless`（解釈実行）に固定した。
   - そのほか `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`（サイト：strict-origin-when-cross-origin、管理画面：no-referrer）、`Permissions-Policy`（カメラ・マイク・位置情報など全部オフ）、`Cross-Origin-Opener-Policy: same-origin`。
4. **データベースの既定拒否を全オブジェクトで検査するテスト**（`security.test.ts`）：public の全テーブルが RLS 有効かつ強制、anon / authenticated にテーブル・ビュー・シーケンス・関数の権限が一つもない、SECURITY DEFINER 関数は search_path 固定。新しい migration で漏れても CI で落ちる。
5. **監視は 2 つの入口**。
   - `GET /api/health`（公開）：データベースへの往復だけ。応答は ok／ng と所要時間のみ（版数・ホスト名・エラー文は出さない）。外形監視（1 分ごと）の対象。
   - `GET /api/internal/ops-status`（`CRON_SECRET`）：人が対応すべきこと。`page`（すぐ対応：停止した決済通知、15 分以上処理されない通知、終わらない退会）と `ticket`（当日中：1 時間以上確定しない Web 決済、要確認の注文、止まった・失敗した変換）。`page` があれば 503 を返すので、普通の HTTP 監視で通知できる。対応手順は `docs/runbook.md`。
6. **復元演習はスクリプトで毎回同じ手順**（`scripts/restore-drill.sh`）：pg_dump（custom 形式）→ 新しいデータベースに pg_restore → 注文・権利・決済通知・作品・ロイヤリティ確定・監査ログの件数と内容のハッシュが一致すること、購入・返金の関数があること、RLS と権限が保たれていることを確認。復元先の名前は `restore_drill_` で始まるものしか受け付けない（既存のデータベースを壊さない）。本番のバックアップは Supabase の日次バックアップと PITR を使い、その復元先に対してこのスクリプトを実行する。
7. **アクセシビリティ（T28）は axe-core（WCAG 2.1 A/AA）と 320px 幅のリフローで主要 17 画面を検査**し、見つかったものを直した：補助テキストの色のコントラスト不足（`--muted` を #73737f → #8e8e9a、アプリも同様）、作品一覧の絞り込みのタブに許されない ARIA 属性（ページを移動するリンクなので `nav` と `aria-current` に変更）、320px 幅でログイン・ライブラリ・アカウントが横にはみ出す。

## 結果
- 外部の相手が止まっても、画面や cron が無期限に待たない。
- ヘッダーの設定は domain の関数で、テストで中身を固定している。
- 監視とその対応手順、復元の確認方法が、運営者が設定すれば動く形になった。

## 未検証・残課題
- 実ドメイン（https）での CSP・HSTS の動作、Stripe Checkout からの戻り、Supabase Auth の実 URL での通信（verification.md C19）。
- nonce による `script-src` の強化。
- 本番の Supabase バックアップからの復元演習（運営者、verification.md C20）。
- 監視サービスの設定と通知先（運営者、runbook.md）。
- アプリの VoiceOver / TalkBack・文字サイズ最大での確認（実機、C21）。
- `pnpm audit`：本番依存に moderate 2 件（Expo のビルド用ツールが使う minimatch）。実行時に信頼できない入力を受けないため受容し、Expo の更新時に再確認する。

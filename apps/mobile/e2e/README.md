# 実機 E2E（Maestro）— 未実行

QA.md スプリント5「実機E2E」の準備。**このリポジトリのコンテナには実機・シミュレーターがないため一度も実行していない**（`docs/phase1/verification.md` の該当行を参照）。
初回実行で文言や待ち時間を合わせる前提の下書き。

## 前提
- EAS development build（Expo Go 不可：IAP とバックグラウンド再生のため）を実機またはシミュレーターに入れる
- API / Supabase は **sandbox**（`APP_ENV=dev` または staging）。本番課金は運営者承認まで行わない
- iOS：App Store Connect の Sandbox テスター、Android：ライセンステスター
- 画面は表示文言と accessibilityLabel で探す（testID は未付与）

## 実行
```sh
maestro test -e APP_ID=jp.example.audio.dev -e PRODUCT_ID=<公開中の作品UUID> apps/mobile/e2e/01-browse-preview.yaml
maestro test -e APP_ID=... -e EMAIL=<テスト用メール> -e OTP_CODE=<受信したコード> apps/mobile/e2e/02-login.yaml
maestro test -e APP_ID=... -e PRODUCT_ID=<未購入の作品UUID> apps/mobile/e2e/03-purchase-sandbox.yaml
maestro test -e APP_ID=... apps/mobile/e2e/04-account.yaml
# Phase2（各機能のフラグを有効にしたサーバーで。docs/phase2-enable.md）
maestro test -e APP_ID=... apps/mobile/e2e/05-playlists.yaml      # FEATURE_PLAYLISTS
maestro test -e APP_ID=... apps/mobile/e2e/06-photobook.yaml      # FEATURE_PHOTOBOOK_VIEWER、PREMIUM を購入済み
maestro test -e APP_ID=... apps/mobile/e2e/07-notifications.yaml  # FEATURE_NOTIFICATIONS、EAS の push 設定済み
maestro test -e APP_ID=... apps/mobile/e2e/08-sleep.yaml          # 長尺作品を購入済み
```
`02` の確認コードはメールで届くため、受け取ってから環境変数で渡す（自動取得はしない）。

## 手動で確認すること（自動化しない）
- ストアの購入シート（Face ID / パスワード）：`03` は購入ボタンを押したあと人が承認する
- 機内モードでのダウンロード済み作品の再生、7日を超えたライセンス期限
- ロック画面・コントロールセンターからの再生操作、イヤホン抜き差しでの一時停止
- 返金（App Store / Google Play 側の操作）後に再起動して再生できなくなること

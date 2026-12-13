# 開発キット v0.1 の矛盾・未確定事項（2026-12-10 レビュー）

CLAUDE.md の「最初に矛盾・未確定項目を列挙」に対応。**決定** は本リポジトリで暫定採用した内容（ADR 参照）、**要判断** は運営者の判断・契約・法務確認が必要な項目。

## A. 仕様間の矛盾・あいまいさ

| # | 箇所 | 内容 | 暫定対応 |
|---|---|---|---|
| A1 | QA.md Phase0 ↔ CLAUDE.md 手順5 | QA は「Phase0 失敗時は Phase1 に進まない」、CLAUDE.md は Phase1 のコミット分割まで求める | **2026-12-11 運営者判断で Phase1 を並行開始**（ADR-0009）。Phase0 の残り（実機・sandbox・ストア）は未実施のまま。失敗時は影響範囲を止めて設計修正。リリース関連は Phase0 合格まで停止 |
| A2 | schema.sql `freeze_product_tracks` | SKU が1件でもあれば凍結 ⇔ SKU を削除すれば凍結解除できてしまう。SPEC「セット購入時は構成スナップショット固定」も満たさない | `order_items` に注文時スナップショット、`composition_frozen_at`（解除不可）、SKU 削除禁止トリガー（ADR-0003） |
| A3 | API.md 権利判定 SQL | `o.environment='production'` 固定だと staging で sandbox 購入を検証できない | 判定関数に環境を引数で渡し、デプロイ環境から決定（prod→production、他→sandbox）。T25 を担保 |
| A4 | PAYMENT.md「部分返金は担当確認」↔ API.md 判定 SQL が `partially_refunded` を有効扱い | 整合しているが明文化が必要 | 部分返金は権利を残し `needs_review` を立てる。自動失効しない |
| A5 | orders.state `revoked` と `refunded` の違いが未定義 | — | `refunded`=返金、`revoked`=チャージバック敗訴・ストア側取消など。どちらも当該注文由来 grant を失効 |
| A6 | SPEC「販売停止と既購入者の再生禁止は別操作」↔ schema に再生禁止の根拠記録なし | — | `tracks.playback_blocked_reason` 必須化、admin のみ、監査ログ |
| A7 | SPEC 商品表 SHORT「5–15分」↔ 試聴 30–90 秒 | SHORT が短い場合も試聴は独立ファイル | assets に preview 長 30–90 秒の制約 |
| A8 | `products.price_jpy` の意味 | ストア価格は SDK から取得とあり、DB 価格の用途が不明 | Web(Stripe) 表示価格かつ注文金額の基準。ネイティブでは表示しない |
| A9 | Web 購入の Webhook 先 | RevenueCat は Web Stripe も扱えるが PAYMENT は Stripe 直結 | Stripe 直結。RevenueCat の Web Billing は使わない |
| A10 | webhook「永続化してから 2xx、非同期処理」↔ サーバーレス実行 | 非同期ワーカーの置き場所が未定 | 受信時に inbox 保存→同リクエスト内でベストエフォート処理→定期 drain（`/api/internal/billing-drain`）で再試行（ADR-0004） |
| A11 | README の日付 2026-12-11、作業日 2026-12-10 | SOURCES の確認日も未来日付 | 実害なし。資料の再確認日を各 ADR に記録 |
| A12 | SPEC 「音声を勝手にノーマライズしない」↔ 品質目標 -20〜-24 LUFS | 目標値を自動補正に使うと矛盾 | 変換ジョブは**測定のみ**、目標外は警告（手動判断） |

## B. 未確定（要判断）

| # | 項目 | 必要な判断 / 情報 | 影響 |
|---|---|---|---|
| B1 | 名称 → **決定（2026-12-11）: omimii / オミミィ** | 残：J-PlatPat 称呼検索（「オミミ」「ミミ」類似、9類・41類）、ドメイン（omimii.com / .jp、omimi.jp の防衛取得）、SNS ハンドル、国内 App Store / Google Play 重複確認 | `BRAND_NAME` / `BRAND_NAME_KANA` 設定のみ。DB/SKU には未使用。内部コードネーム `mimii` は据え置き。経緯は下記「B1 メモ」 |
| B2 | 運営法人・ストア開発者アカウント名義 | 契約 | バンドルID、特商法表示、Stripe アカウント |
| B3 | ストア価格点 | 480/1,650円が Apple/Google の価格点に存在するか | 価格の最終決定 |
| B4 | SKU 数と命名 | 1作品×(Apple, Google)＝単品25＋セット5で60 SKU。登録工数・審査 | SKU 接頭辞は `SKU_PREFIX`（中立値）で設定 |
| B5 | Web 購入作品のアプリ内表示 | Apple 3.1.3(b) 等の審査見解 | 現状はサーバー上は共通権利。アプリ内表示可否は審査前に確認 |
| B6 | 退会時の保持期間 | 会計帳簿の法定保存年限、個人情報の削除範囲 | 現実装：注文は匿名化して保持、プロフィール・推し・再生位置・DL ライセンスは削除（ADR-0008） |
| B7 | オフラインライセンス期間・端末数 | 7日（仮）、同時5端末（仮） | 設定値・DB 関数の定数 |
| B8 | 契約終了後の既購入者再生 | `continuing_access` を作品単位で反映するか | 現状は契約終了で再生は止めない（明示の playback_blocked のみ停止） |
| B9 | 二者承認 | 「推奨」を必須にするか | 現状は既定で必須（`p_require_dual_approval=true`） |
| B10 | ホスティング | API（Next.js）を Vercel / Cloudflare / 他のどれに置くか | コードはどこでも動く構成。CRON 設定先が変わる |
| B11 | 成人確認・契約書の保管先 | `terms_ref` が指す文書管理システム | DB には参照IDのみ |
| B12 | 分析基盤 | イベント送信先 | Phase1 で決定。PII・音声 URL は送らない |
| B13 | DL ファイルの暗号化 | SPEC 6「可能なら」。再生時の復号方式（ストリーミング復号）が必要 | 現状はアプリ専用領域に平文保存＋署名ライセンスで再生制御（ADR-0007） |
| B15 | ロイヤリティ精算の税務 | 消費税の計算方法、源泉徴収の対象（個人・報酬区分）と税率、インボイス登録番号の要否を税理士に確認 | 率は管理画面の設定で変更可。計算方法は ADR-0011 の暫定 |
| B16 | ロイヤリティの分配対象額・期間 | 純売上（手数料控除後）か税抜売上か、期間の起算日（各作品の公開日で良いか）、収録費の扱い | 契約ごとに `royalty_base`・`royalty_months` を選べる。起算は作品の初回公開日 |
| B17 | ストア手数料の実額との照合 | ~~支払レポートの取り込み方法~~（ADR-0017 で決定：Stripe 項目別 CSV・Google Play 収益 CSV・App Store 財務レポートを管理画面で取り込み、合う注文は実額の手数料を使う）。残り：各社の実物のレポートで列・符号・期間を確認（C26）、円以外の通貨・為替、App Store の Partner Share・Google の Tax 行に含まれる消費税の扱い（B15） | 円（JPY）の売上・返金だけを取り込み、他は「対象外」として件数だけ残す。実額がない注文は概算率のまま（ADR-0017） |
| B18 | 一部返金の扱いとロイヤリティ | 一部返金のとき権利を残すか止めるかの基準、止めた場合にタレントへの分配から差し引く額（全額か返金額か） | 管理画面で人が判断（ADR-0012）。止めた場合は精算で売上全額を差し引く |
| B19 | ストア購入の別アカウントへの移行 | 機種変更・アカウント作り直しで「前のアカウントの購入を移したい」と言われたときの本人確認と手順 | 自動では移さない（`transfer_needs_support`）。手順は未整備 |
| B14 | アプリ内の文言 | 購入確認・退会・規約類・エラー文の最終文言 | 開発側の仮文言。規約・プライバシー・特商法の本文は運営者が作成（画面は項目のみ表示） |

## C. 本環境で確認できなかった外部仕様（要再確認）

| # | 項目 | 状態 |
|---|---|---|
| C1 | RevenueCat webhook のイベント型・フィールド名（`NON_RENEWING_PURCHASE`、返金時の `CANCELLATION`+`cancel_reason`、`environment`、`store` 等） | 公式ドキュメントのホストがネットワーク制限で参照不可。**記憶ベースの実装**。アダプタ1ファイルに隔離（`packages/server/src/billing/revenuecat.ts`） |
| C2 | RevenueCat REST `GET /v1/subscribers/{id}` の `non_subscriptions` 形状 | 同上。v2 API への移行要否も未確認 |
| C3 | RevenueCat の restore 時挙動設定（移管しない設定の正式名） | 同上 |
| C4 | expo-audio のバックグラウンド・ロック画面 | **npm パッケージの型定義とネイティブソースで確認済み**（`shouldPlayInBackground`、`setActiveForLockScreen`、Android は lock screen 有効化なしだと約3分で停止、両OSでイヤホン抜去時停止）。実機動作は未確認 |
| C5 | Expo SDK 58 互換表 | `expo` パッケージ同梱の bundledNativeModules.json と一致させた。`expo install --check` は api.expo.dev がネットワーク制限で実行不可 |
| C6 | Apple / Google 日本の外部決済制度 | Phase1 では対象外。確認不要 |

### B1 メモ（名称決定の経緯）
- 候補 mimii / omimii を比較。mimii は検索上「mimi」に寄せられ、同カテゴリの音声アプリ（MiMi 等）や聴覚系 mimi ブランドと競合。omimii は完全一致の既存利用が見当たらず（米国向け検索での確認のみ、日本の検索結果は未確認）、「お耳」で ASMR と意味が通る。
- リスク：「omimi」への打ち間違い（→ omimi 系ドメインの取得とリダイレクトを検討）、一般語「おみみ」での上位表示は狙えない（指名検索は「オミミィ」「omimii」で取る）。
- カタカナ表記「オミミィ」は 11 画（流派により吉とされる、参考程度）。
- 商標登録の有無は運営者が J-PlatPat で確認する（開発側では未確認）。

# ストア申請の手順書（運営者が自分で申請するとき）

2026-12-18 作成。上から順に進めれば申請まで行ける順番にしてある。貼り付ける文・申告の中身は `docs/store/submission.md`、確認の項目は `docs/store-checklist.md`。

- 画面の名前やボタンの場所は、Apple・Google が予告なく変えることがある。ここに書いた名前と違うときは、近い名前の項目を探す。
- 開発側（このリポジトリ）でできていることと、運営者にしかできないこと（アカウント・契約・お金・最終の文言）を分けて書いた。運営者の作業には **【運営者】** と付けた。

## 用語（最初に読む）
| 言葉 | 意味 |
|---|---|
| 審査 | Apple・Google の担当者が、アプリを実際に触ってルールに合っているか確かめること。数日かかり、差し戻されることもある |
| ビルド | ストアに上げるアプリの本体ファイル。iOS は `.ipa`、Android は `.aab`。EAS（Expo のサービス）が作る |
| アプリ内課金（IAP） | アプリの中で作品を買うしくみ。1 作品ずつ「非消費型」（一度買えばずっと使える）として登録する |
| sandbox | お金が動かない、テスト用の購入の環境。審査の担当者もこれで買う |
| TestFlight / 内部テスト | ストアに出す前に、決めた人だけに配るテスト版 |

## 0. 事前に用意するもの
1. **【運営者】Apple Developer Program**（法人。D-U-N-S 番号が必要）と **Google Play Console**（組織のアカウント）。
   - 個人の Google アカウントで作ると、公開前に「テスターを集めて一定期間テストする」条件が付くことがある。法人として登録する。
2. **【運営者】本番のサーバー**が動いていて、次の URL がブラウザで開けること（審査の担当者も開く）：
   - `https://<本番のドメイン>/legal/privacy`（プライバシーポリシー）
   - `https://<本番のドメイン>/legal/contact`（お問い合わせ）
   - `https://<本番のドメイン>/account/delete`（アカウントの削除。Google Play で使う）
3. **【運営者】バンドル ID・パッケージ名を決める**（例：`jp.<会社のドメインを逆に>.<アプリ>`。ブランド名を入れない。一度決めたら変えられない）。`APP_BUNDLE_ID` に入れる。
4. **【運営者】審査用アカウント**（ADR-0035、operator-setup 1.5）：
   - 運営者が受け取れるメールアドレスで、アプリから一度ログインしてアカウントを作る。
   - sandbox で作品を 1 つ以上購入済みにする。
   - 申請の直前に、サーバーの環境変数 `REVIEW_LOGIN_EMAIL`・`REVIEW_LOGIN_CODE`（ランダムな 10 桁）・`REVIEW_LOGIN_UNTIL`（審査が終わりそうな日時）を入れて `FEATURE_REVIEW_LOGIN=true` にする。
5. 開発側で用意済み：
   - アイコン・起動画面（`apps/mobile/assets/app/`）、ビルドの設定（`apps/mobile/eas.json`）
   - スクリーンショット（`docs/store/screenshots/`。下の「スクリーンショット」を参照）
   - Google Play の 512px アイコンとフィーチャー グラフィック（`docs/store/screenshots/play/`）

## 1. ビルドを作る（EAS）
1. 【運営者】Expo のアカウントを作り、`apps/mobile` で `npx eas login` → `npx eas init`。表示されるプロジェクト ID を `EAS_PROJECT_ID` に入れる。
2. 【運営者】EAS の環境変数（production）に `APP_BUNDLE_ID`・`APP_SCHEME`・`EXPO_PUBLIC_API_BASE_URL`・`EXPO_PUBLIC_SUPABASE_URL`・`EXPO_PUBLIC_SUPABASE_ANON_KEY`・`EXPO_PUBLIC_REVENUECAT_*`・`EXPO_PUBLIC_LICENSE_PUBLIC_KEY` などを入れる。**秘密の値（service role・Stripe・RevenueCat の secret）は入れない。**
   - サーバーなしで画面と動きだけ先に確かめるなら、見本アプリ（`--profile sample`、Android の APK。`docs/store/sample-app.md`、ADR-0044）。ストアには出さない。
3. 先にテスト版を配る：`npx eas build --profile preview --platform all`。iOS は TestFlight、Android は内部テストに上げ、実機で `docs/operator-todo.md` の 4-1 を確認する。
4. 本番用：`npx eas build --profile production --platform ios`（と `android`）。できたら `npx eas submit --platform ios`（と `android`）で各ストアに送る。

## 2. App Store Connect（iPhone）
1. **新規 App を作る**：「マイ App」→「＋」→「新規 App」。
   - プラットフォーム iOS、名前 `memimi`、主言語 日本語、バンドル ID（0-3 で決めたもの）、SKU（社内の管理番号。何でもよい。ブランド名を避けるなら `app-001` など）
2. **契約・税金・口座**：「ビジネス」（または「契約／税金／口座情報」）で**有料 App の契約**を結び、口座と税の情報を入れる。これがないとアプリ内課金が使えない。
3. **App 情報**：
   - サブタイトル、カテゴリ（submission.md §2）
   - コンテンツ配信権：他人の音声を扱うので「はい（権利を持っている／許可を得ている）」
   - 年齢制限指定：質問に答える（submission.md §3。目安 12+）
4. **App のプライバシー**：プライバシーポリシー URL を入れ、集めるデータを答える（submission.md §4、store-checklist の「申告の下書き」）。トラッキングは「しない」。
5. **価格および配信状況**：アプリ本体は**無料**。配信する国は日本（最初は日本だけを推奨）。
6. **アプリ内課金**（「収益化」→「App 内課金」）：作品ごとに**非消費型**を作る。
   - 製品 ID はアプリの SKU（`<SKU_PREFIX>.<作品>`。ブランド名を入れない）
   - 価格、表示名と説明（日本語）、**審査用のスクリーンショット**（その作品の購入画面）
   - 最初のアプリ内課金は、アプリのバージョンと**一緒に**審査に出す（バージョンのページの「App 内課金」に追加する）
7. **バージョンのページ**（「1.0 提出準備中」）：
   - スクリーンショット：6.9 インチに `docs/store/screenshots/ios-6.9/01.jpg`〜`06.jpg`（順番どおり）
   - プロモーションテキスト・説明・キーワード・サポート URL（submission.md §2）
   - ビルド：EAS から届いたものを選ぶ（届くまで 10〜30 分ほどかかる）
   - **App Review に関する情報**：「サインインが必要」にチェック → ユーザー名に審査用アドレス、パスワード欄に 10 桁のコード。メモに submission.md §5 の英文を貼り、【】を埋める
   - バージョンのリリース：**手動でリリース**を推奨（審査が通っても、運営者が押すまで公開されない）
8. 「審査へ提出」。結果はメールと App Store Connect に届く。差し戻されたら、理由を読んで開発側に共有する。

## 3. Google Play Console（Android）
1. **アプリを作成**：アプリ名 `memimi`、既定の言語 日本語、「アプリ」、「無料」、宣言にチェック。
2. **お支払いプロファイル**（「設定」→「お支払いプロファイル」）：販売者として登録し、口座を入れる。アプリ内アイテムに必要。
3. **ダッシュボードの「アプリのセットアップ」**を上から埋める：
   - プライバシー ポリシー：URL
   - **アプリのアクセス権**：「一部の機能が制限されている」→ ログイン情報に審査用アドレスと 10 桁のコード、手順（submission.md §5 の英文）
   - 広告：含まない
   - コンテンツのレーティング：質問票に答える（submission.md §3）
   - ターゲット ユーザー：13 歳以上（案。子ども向けではない）
   - ニュースアプリ・政府・金融・健康の機能：いいえ
   - **データ セーフティ**：submission.md §4 のとおり。アカウントの削除の URL に `https://<本番のドメイン>/account/delete`
4. **ストアの設定**：カテゴリ（音楽＆オーディオ）、連絡先のメール・ウェブサイト。
5. **メインのストアの掲載情報**：
   - アプリ名・簡単な説明・詳しい説明（submission.md §2）
   - アプリのアイコン：`docs/store/screenshots/play/icon-512.png`
   - フィーチャー グラフィック：`docs/store/screenshots/play/feature-1024x500.png`
   - スマートフォンのスクリーンショット：`docs/store/screenshots/android-phone/01.jpg`〜`06.jpg`
6. **最初のビルドを上げる**：「テスト」→「内部テスト」→ リリースを作成 → EAS の `.aab` を上げる。アプリ内アイテムは、課金の権限が入ったビルドが一度上がってからでないと作れない。
7. **アプリ内アイテム**（「収益化」→「アプリ内アイテム」、一回限りの購入）：作品ごとに、製品 ID（App Store と同じ）・名前・説明・価格。
8. **製品版**：「製品版」→ リリースを作成 → 内部テストと同じビルドを選ぶ → リリースノート → 「審査へ送信」。公開のタイミングは「公開の管理」で手動にできる。

## 4. 審査が通ったら
1. 【運営者】`FEATURE_REVIEW_LOGIN=false` に戻す（戻し忘れても `REVIEW_LOGIN_UNTIL` を過ぎれば無効になる）。
2. 公開する（App Store は「このバージョンをリリース」、Google Play は「公開の管理」）。
3. 審査の担当者が退会を試していたら、審査用アカウントは消えている。次の審査の前に作り直す。

## スクリーンショット（`docs/store/screenshots/`）
- `ios-6.9/`（1320×2868）と `android-phone/`（1080×1920）、各 6 枚。上の文は submission.md §6 の順番と同じ。
- **今の画像はテスト用の作品（仮の表紙・「テストキャスト」）で撮った下書き。** 実際の作品が入ったら撮り直す：
  1. プレビューを起動（`docs/local-dev.md` のプレビューモード、合成音源つき）
  2. `node scripts/store-screenshots/raw.mjs <作業フォルダ>` → `node scripts/store-screenshots/compose.mjs <作業フォルダ>`
  3. 本番のデータで撮るときは、テストの作品名が写っていないか、写真が契約で許された素材か（C28）を確かめる
- 写真集・ショップなどを ON にしたら、その画面を足す（submission.md「機能を ON にしたとき」）。

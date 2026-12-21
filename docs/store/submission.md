# ストア申請の準備（App Store・Google Play）

2026-12-18 の下書き。運営者が最終の文言・価格・名義を決めてから貼り付ける。申請の順番は `docs/store/procedure.md`、画像は `docs/store/screenshots/`。チェックの項目は `docs/store-checklist.md`、確認の手順は `docs/phase0/verification.md`。

- アプリには Web での購入・プレゼントの案内を書かない（App Store 3.1.1 / 3.1.3）。ストアの説明文も同じ。
- 機能フラグが OFF の機能（写真集・特典・ショップ・くじ・プレゼント・お知らせ）は、ON にしてから説明文・スクリーンショット・申告に足す（下の「機能を ON にしたとき」）。

## 1. アプリの設定（開発側で用意済み）

| 項目 | 値 | 場所 |
|---|---|---|
| 表示名 | 本番 `memimi`（`BRAND_NAME`）、テスト版 `memimi β`、開発版 `memimi dev` | `apps/mobile/app.config.ts`（`APP_VARIANT`） |
| ビルドの種類 | development / preview（内部テスト）/ production（ストア）。ビルド番号は EAS が数える | `apps/mobile/eas.json` |
| バージョン | `1.0.0`（`APP_VERSION`） | app.config.ts |
| バンドル ID・パッケージ名 | `APP_BUNDLE_ID`（運営者が登録したもの。今は仮の `jp.example.audio.dev`） | app.config.ts |
| URL スキーム | `APP_SCHEME`（サーバーの `APP_SCHEME` と同じ値） | app.config.ts |
| アイコン | 墨版（B-1）。iOS 1024px（透過なし）、Android のアダプティブアイコン（前景・単色）、通知アイコン（白） | `apps/mobile/assets/app/`（`docs/brand/memimi-icon-ink.svg` から作成） |
| 起動画面 | 生成り `#F6F4EF` に目と耳のマーク | `expo-splash-screen` |
| 権限 | 写真への**追加だけ**（購入特典の壁紙を保存するとき）。マイク・位置情報・連絡先・カメラ・トラッキングは使わない | app.config.ts |
| 背景再生 | iOS `UIBackgroundModes: audio`、Android `mediaPlayback` のフォアグラウンドサービス | expo-audio |

運営者がすること：EAS のプロジェクトを作り `EAS_PROJECT_ID` を設定、`APP_BUNDLE_ID`・`APP_SCHEME`・`EXPO_PUBLIC_*`（公開してよい値だけ）を EAS の環境変数に入れる。秘密の値はアプリに入れない。

## 2. 掲載の文（日本語）

### App Store
| 項目 | 上限 | 下書き |
|---|---|---|
| 名前 | 30 文字 | memimi |
| サブタイトル | 30 文字 | 見るたび、聴くたび、好きになる。 |
| プロモーションテキスト | 170 文字 | 推しの声を、あなたの耳元に。ASMR・シチュエーションボイスを 1 作品ずつ購入して、何度でも聴けます。 |
| キーワード | 100 文字（カンマ区切り） | ASMR,ボイス,シチュエーションボイス,声優,睡眠,癒し,バイノーラル,音声作品,推し,囁き |
| カテゴリ | — | 第一：ミュージック（案。エンターテインメントも可）。第二：エンターテインメント |
| サポート URL | — | `https://<本番のドメイン>/legal/contact` |
| プライバシーポリシー URL | — | `https://<本番のドメイン>/legal/privacy` |

### Google Play
| 項目 | 上限 | 下書き |
|---|---|---|
| アプリ名 | 30 文字 | memimi |
| 簡単な説明 | 80 文字 | ASMR・シチュエーションボイスを 1 作品ずつ購入して、オフラインでも何度でも聴ける音声アプリ。 |
| カテゴリ | — | 音楽＆オーディオ（案） |
| アカウント削除の URL | — | `https://<本番のドメイン>/account/delete`（アプリを入れていなくても読める。ログインして退会できる） |

### 詳しい説明（両ストア共通、4,000 文字まで）
```
memimi は、キャストの声を 1 作品ずつ購入して楽しむ、ASMR・シチュエーションボイスのアプリです。

■ 買った作品は、ずっとあなたのもの
月額ではありません。気になる作品だけを購入でき、購入した作品は何度でも聴けます。購入前に試聴もできます。

■ 眠る前に、移動中に
・画面を消しても、ほかのアプリを使っていても再生が続きます
・スリープタイマーで、決めた時間に静かに止まります
・長い作品はチャプターから聴けます
・作品をダウンロードすれば、電波のない場所でも聴けます

■ 好きなキャストを Like
キャストを Like すると、新しい作品が見つけやすくなります（「Like」タブ）。

■ ご注意
・作品の購入には App Store / Google Play のアプリ内課金を使います
・オフライン再生には、定期的にインターネットへの接続が必要です
・音声を録音・複製・再配布することはできません
```
機能を ON にしたら足す行の例：「■ デジタル写真集」「■ 購入特典（壁紙・ボイス・動画）」「■ プレイリスト」「■ 新作のお知らせ」「■ グッズ」。

## 3. 年齢区分（案。最終の回答は運営者が作品の内容を見て決める）
- 性的な内容・ヌード：なし（成人向けの音声は扱わない）。恋愛のシチュエーションの演技：**軽度の性的なテーマ／成人向けのテーマ（まれ・軽度）**として答える。
- 暴力・ギャンブル・薬物：なし。くじをアプリで売る場合（`FEATURE_SHOP_LOTTERY_IN_APP`）は「ギャンブル（模擬）」の扱いを C42 で確かめてから答え直す。
- ユーザーどうしのやり取り・位置情報の共有：なし。アプリ内課金：あり。
- 目安：App Store 12+、Google Play（IARC）12 歳以上。写真集を出すときは写真の内容に合わせて見直す（C28）。

## 4. プライバシーの申告（App Privacy・データセーフティ）
`docs/store-checklist.md` の「申告の下書き」が基本。機能ごとに足すもの：

| 機能 | 足すデータ | 用途 | ユーザーに紐付く |
|---|---|---|---|
| 基本 | メールアドレス、ユーザー ID、購入履歴、製品の操作（Like したキャスト・再生位置）、端末内で作る ID（オフラインのライセンス） | アプリの機能 | はい |
| 基本 | 製品の操作（作品ページ・試聴・再生の回数、日ごとの合計） | 分析 | いいえ |
| プレイリスト | その他のユーザーコンテンツ（プレイリスト名と曲順） | アプリの機能 | はい |
| 新作のお知らせ | 端末の ID に当たるか確認中の push トークン（B24） | アプリの機能 | はい |
| ショップ（グッズ） | 氏名・住所・電話番号（お届け先。支払い画面で入力） | アプリの機能（配送） | はい |
| 写真集・特典 | 追加のデータなし（壁紙を写真に保存するときの「追加だけ」の権限は、データの収集に当たらない） | — | — |

- トラッキング：しない。広告 ID：使わない。第三者への販売：しない。
- 通信の暗号化：はい。削除の依頼：アプリの「Me」タブ → 退会、Web の `/account/delete`。

## 5. 審査メモ（App Review Information / アプリのアクセス権）

**審査のログイン**：審査用アカウントだけ、決まった 10 桁のコードで入れる（ADR-0035）。申請の前にサーバーで `FEATURE_REVIEW_LOGIN=true`・`REVIEW_LOGIN_EMAIL`・`REVIEW_LOGIN_CODE`・`REVIEW_LOGIN_UNTIL` を入れる（operator-setup 1.5）。【】は申請のときに運営者が書く。担当者が「退会」を試すとアカウントが消えるので、次の審査の前に作り直す。

```
Thank you for reviewing memimi.

memimi is a store for Japanese ASMR / voice drama audio. Each work is a non-consumable
in-app purchase. There is no subscription.

Sign in
- Email: 【review account email】
- Code: 【the 10-digit review code】 (enter the email, tap "コードを送信", then enter this code
  instead of the emailed one; it works only for this review account)

What to try
1. Home → open any work → play the short preview (no sign-in needed).
2. Sign in → open the work 【sandbox product name】 → Buy (sandbox) → it appears in Library.
3. Library → play; lock the screen: playback continues (background audio is used only to play
   purchased works and previews).
4. Download the work → turn on Airplane Mode → it still plays.
5. My page → Restore purchases. My page → Delete account (re-confirmation by email code).

Notes
- Prices are shown from StoreKit / Google Play Billing; all digital content is bought in the app.
- The app does not record audio and has no microphone permission.
- Photos permission is add-only, asked only when the user saves a purchase-bonus wallpaper.
```

## 6. スクリーンショットの構成（6.9 インチ iPhone・Android の縦。テスト用の作品で撮った下書きは `docs/store/screenshots/`）
1. ホーム（誌面の UI、表紙が並ぶ）—「推しの声を、耳元に。」
2. 作品のページ（試聴・価格）—「試聴してから、1 作品ずつ」
3. プレーヤー（夜の UI、ロック画面のコントロール）—「画面を消しても、眠るまで」
4. スリープタイマー・チャプター —「決めた時間に、静かに止まる」
5. ダウンロード（機内モード）—「電波がなくても聴ける」
6. ライブラリ —「買った作品は、ずっと手元に」

- 実在のタレントの写真・声を使うのは、契約で許された素材が揃ってから。それまではテスト用の作品（仮の表紙）で構成だけ決める。
- 写真集・ショップを出すときは、その画面を足す（露出度の高い写真は使わない。C28）。

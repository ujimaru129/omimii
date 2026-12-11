# Phase1 進捗記録

開始：2026-12-11（ADR-0009：Phase0 の実機・ストア検証と並行）。スプリントの順番は QA.md に従う。

## スプリント状況
| # | 内容（QA.md） | 状態 |
|---|---|---|
| 1 | monorepo・CI・環境設定・migration・テストデータ／**外部決済なしのカタログと Auth** | **実装済み**（下記）。実機表示は未確認 |
| 2 | CMS・音源アップロード・変換・公開ゲート／商品詳細・試聴 | 未着手（商品詳細・試聴はスプリント1で先行実装） |
| 3 | grant と認可 API・メディア Worker・プレイヤー・ライブラリ | API・Worker は Phase0 で実装済み。プレイヤー（本番画面）とミニプレイヤーは未着手 |
| 4 | RevenueCat/Stripe sandbox・webhook・照合・復元・返金 | サーバー側は Phase0 で実装済み。アプリ／Web の購入導線は未着手（運営者のストア設定待ち） |
| 5 | DL ライセンス・推し・管理売上・プライバシー・実機 E2E・審査 | 推し API・画面はスプリント1で先行実装。他は未着手 |

## スプリント1 の内容
### API（`packages/server/src/catalog.ts`）
- `GET /v1/catalog`：cursor ページング、種別／キャスト／タグ／文字／尺で絞り込み。公開中かつ販売期間内だけ
- `GET /v1/casts`、`GET /v1/casts/:slug`
- `GET /v1/library`：トラック単位、`active / revoked / blocked`、メディア URL は返さない
- `GET / PUT / DELETE /v1/follows`
- `GET /v1/products/:idOrSlug`：slug でも引ける（Web の SEO URL 用）

### アプリ（`apps/mobile`）
- タブ：ホーム H01 / 探す H02 / 推し F01 / ライブラリ L01 / マイページ M01。キャスト C01、商品詳細 P01、ログイン A01（メール OTP）
- 認証は Supabase Auth のみ（DB には直接つながない）。セッションは Keychain / Keystore（expo-secure-store）
- 後のスプリントに属する機能（購入・復元・退会・規約ページ・通知・再生）は **「準備中」と表示して無効化**。動くふりはしない
- アプリ内の価格はストア SDK から取るため、ストア連携前は価格を表示しない

### Web（`apps/web`）
- トップ（新着・キャスト）、商品ページ W01 `/products/:slug`（試聴・税込価格・収録内容・JSON-LD・canonical）、キャストページ `/casts/:slug`
- 公開ページは DB と試聴 URL の設定だけで動く（決済や署名の秘密鍵を読み込まない）
- Web 購入（ログイン・Stripe Checkout）は「準備中」表示

## 検証結果（2026-12-11）
| 項目 | 結果 |
|---|---|
| lint / typecheck（6 パッケージ） | 0 件 / 成功 |
| テスト | domain 23、transcode 3、media worker 9、server 41（うちカタログ系 12 件を追加）すべて合格 |
| T01（ゲスト閲覧・試聴、フル音源 URL なし）／T11・T21（ライブラリの他人分が見えない）／T07・T20（セット返金後も単品は残る・返金分は revoked）／T25（sandbox 購入は本番に出ない） | 結合テストで確認 |
| Web ビルド・表示 | `next start` ＋ seed 済みローカル DB でトップ・商品・キャストが 200、存在しない商品は 404、未知パラメータ 400、未ログインのライブラリ 401。スクリーンショット：`docs/phase1/screens/` |
| アプリのビルド | `expo export --platform ios` でバンドル成功（1340 モジュール）。バンドル内にサーバー用の秘密情報の文字列がないことを確認 |

## 未検証（成功扱いにしていないもの）
- **アプリの実機・シミュレーター表示は未確認**（この環境に iOS / Android がない）。画面の見た目・操作・VoiceOver/TalkBack（T28）は実機で確認が必要
- **メール OTP ログインは実 Supabase で未検証**（Supabase local はこの環境で動かせない）。メールテンプレートを OTP コード表示にする設定が必要（docs/operator-setup.md）
- スクリーンショットのジャケット画像は代替表示（seed の placehold.co がこの環境から接続できないため）
- 表示速度（再生開始 p95 など）は未計測

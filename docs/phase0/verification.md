# Phase0 検証記録

記録日：2026-12-10。環境：クラウド開発コンテナ（Linux、Node 22.23.5、PostgreSQL 16.15、FFmpeg 6.1.1、wrangler 4.173.0 / workerd ローカル）。
**実機（iOS / Android）とストア sandbox は未接続のため未検証。** 下表の「未」は成功扱いにしていない。

## 1. サマリ
| QA Phase0 項目 | 状態 | 根拠 |
|---|---|---|
| 非消費型購入・保留・復元・返金（sandbox 実機） | **未** | 運営者のストア/RevenueCat 設定待ち（docs/operator-setup.md 2–3） |
| RevenueCat 非サブスク照合 API・イベント型の確認 | **未**（設計済み） | 公式資料ホストがネットワーク制限で参照不可。アダプタ隔離（ADR-0004） |
| サーバー側の権利付与ロジック | 済 | 結合テスト 28 件（§3） |
| 10 分 / 180 分音源の配信（Range・シーク・チケット期限） | 済（サーバー側） | workerd ローカル＋ローカル R2（§4） |
| バックグラウンド・ロック画面・タイマー・オフライン（実機） | **未** | PoC 画面は実装済み（apps/mobile）。§5 手順で実施 |
| ストア SKU 制約・価格点・審査・併売・名称 | **未** | 運営者タスク（docs/store-checklist.md） |

**判定：Phase0 は未完了。** 2026-12-11 の運営者判断で Phase1 の開発は並行して開始した（ADR-0009）。ストア提出・本番課金・本番デプロイは Phase0 の残り項目が合格するまで行わない。

## 2. 静的チェック
| コマンド | 結果 |
|---|---|
| `pnpm lint` | 0 件 |
| `pnpm typecheck`（6 パッケージ） | 成功 |
| `pnpm --filter @mimii/web build`（Next.js 16.5.1） | 成功、API ルート 11 本 |
| `expo install --check` | **未実施**（api.expo.dev がネットワーク制限） |

## 3. 自動テスト（2026-12-10 実行）
| パッケージ | 件数 | 対応する受入項目 |
|---|---|---|
| packages/domain | 22 合格 | T15（チケット期限）、T18（タイマー・フェード純粋関数）、T21（ライセンスのユーザー/端末束縛）、時刻巻き戻し、T25（環境判定） |
| packages/server | 29 合格 | T01, T02, T03, T04, T05, T06, T07, T08, T09, T10/T11（sync）, T12, T13（Web 購入）, T14, T19/T20（ライセンス発行・返金後拒否）, T22, T23, T24, T25, T26、同時購入、部分返金、受信箱の同時処理（各イベント1回のみ）、匿名購入拒否、RLS 既定拒否、監査ログ不変 |
| workers/media | 9 合格 | T15（403/416）、T16（中間 Range）、HEAD、If-Range、CORS、パストラバーサル、ヘッダー方式チケット |
| jobs/transcode | 3 合格 | マスター QC（48k/24bit/ステレオ/モノラル化検出）、faststart、試聴 30–90 秒 |

テスト DB は素の PostgreSQL 16 ＋ Supabase shim（ADR-0006）。**Supabase 実環境では未実行。**
RevenueCat / Stripe はフェイク実装（プロバイダが「確認した」取引をテストが決める）。実 API との結合は未検証。

## 4. メディア配信（サーバー側 PoC）
workerd（`wrangler dev --local`）＋ローカル R2 に配置し、`pnpm --filter @mimii/media-worker poc:check` で検証。

### 4.1 10 分（600 s）
| 項目 | 結果 |
|---|---|
| 変換結果 | AAC-LC 48 kHz 2ch、600.000 s、15,045,696 B（実効 199 kbps）、box 順 `ftyp, moov, free, mdat`（faststart） |
| 試聴ファイル | 独立 60 s、967,422 B |
| HEAD | 200、`accept-ranges: bytes`、ETag あり、`cache-control: private, no-store` |
| 中間 Range 64 KiB | 206、`bytes 7522848-7588383/15045696`、13 ms（ローカル） |
| 範囲外 | 416、`content-range: bytes */15045696` |
| 期限切れチケット | 403（`x-ticket-error: expired`） |
| 改ざんチケット | 403 |
| HTTP 越し中間（300 s）シーク後 5 s デコード | 成功、107 ms |

### 4.2 180 分（10,800 s）
| 項目 | 結果 |
|---|---|
| 変換結果 | AAC-LC 48 kHz 2ch、10,800.000 s、270,788,230 B（実効 199 kbps）、`ftyp, moov, free, mdat`（faststart）。変換時間 22.5 分（4 vCPU、マスター 3.1 GB 生成含む） |
| HEAD | 200、size 270,788,230、ETag、`private, no-store` |
| 中間 Range 64 KiB | 206、`bytes 135394115-135459650/270788230`、16 ms |
| 範囲外 / 期限切れ / 改ざん | 416 / 403 expired / 403 |
| HTTP 越し 5,400 s（中間）シーク後 5 s デコード | 成功、140 ms。Worker ログ上は Range リクエストのみで全体取得なし（T16 サーバー側） |

### 4.3 所見
- **ログへのチケット漏えい（修正済み）**：`/m/<ticket>` 形式では wrangler のリクエストログに URL ごとチケットが記録された。本番の Cloudflare ログでも URL は記録されうるため、`GET /m` ＋ `Authorization: Bearer <ticket>` 方式を追加し、API 応答 `stream.{url,headers}` とモバイル PoC の既定をヘッダー方式にした。workerd 上でログが `GET /m 206` のみになることを確認。expo-audio が全 Range リクエストにヘッダーを付けるかは**実機で確認**（D2b）。URL 方式は後方互換のフォールバックとして残す（TTL 5 分）。
- 合成トーンは AAC エンコーダで目標 256 kbps を下回る（約 199 kbps）。SPEC の「約 19.2 MB/10 分」は実音源で再計測が必要。
- ローカル計測の時間は実ネットワークの p95 目標（3 秒）の根拠にならない。実機・実回線で測る。

## 5. 実機検証手順（未実施・運営者/開発者が実施）
準備：`docs/local-dev.md` の「モバイル」で development build を作成。API と media Worker を同一 LAN で起動（`--ip 0.0.0.0`）。

| # | 手順 | 期待 | iOS | Android |
|---|---|---|---|---|
| D1 | 10 分を再生→画面ロック→5 分待つ | 再生継続、ロック画面に曲名・±15 秒 | 未 | 未（3 分で止まらないこと） |
| D2 | 180 分を再生→「中間へ」 | 3 秒以内に再生再開、全体 DL なし（Worker ログで Range のみ） | 未 | 未 |
| D2b | ヘッダー方式で 180 分の中間シーク | Worker ログに `GET /m 206` が並び、401/403 がない（全 Range にヘッダー付与） | 未 | 未 |
| D3 | チケット再生→5 分超えて継続 | 期限 30 秒前に自動更新、同位置から継続、音切れ時間を記録 | 未 | 未 |
| D4 | タイマー 15 分→ロック | 15 分±5 秒で 5 秒フェード停止 | 未 | 未 |
| D5 | 着信 / イヤホン抜去 / Bluetooth 切断 | 一時停止、勝手に再開しない | 未 | 未 |
| D6 | sandbox 購入（単品・セット） | ストア成功は「確認中」、サーバー確認後にのみ所有表示 | 未 | 未 |
| D7 | 購入キャンセル / 保留（Ask to Buy・保留支払い） | エラー扱いなし / 権利なし | 未 | 未 |
| D8 | 購入直後にアプリ強制終了→再起動→再同期 | 権利復元（T10） | 未 | 未 |
| D9 | 別アカウントで復元 | 自動移管なし（T12） | 未 | 未 |
| D10 | sandbox 返金 | webhook で失効、実ペイロードを ADR-0004 表と照合 | 未 | 未 |
| D11 | VoiceOver / TalkBack、文字拡大 | ボタン名・状態が読み上げられる | 未 | 未 |

各項目は端末機種・OS 版・ビルド番号・日時・ログを本ファイルに追記する。不合格時は ADR-0005 の代替案を評価する。

## 6. Phase1 で追加した未検証項目（実環境で確認する）
Phase1 の各スプリントで作ったもののうち、この環境では確認できないもの。詳細は docs/phase1/progress.md。

| ID | 項目 | 期待 | 状態 |
|---|---|---|---|
| C1 | CMS：実 R2 への署名付き PUT（ブラウザから、CORS 経由） | サイズ・Content-Type が違えば R2 が拒否、一致すれば保存（ADR-0010） | 未 |
| C2 | CMS：QC 合格時の private→public コピー、差し戻し時の削除 | public ドメインで試聴が出る／消える | 未 |
| C3 | CMS：実 Supabase の TOTP 登録・検証 | aal2 の JWT で `/api/v1/admin/me` が `mfa: true`、aal1 は 403 | 未 |
| C4 | CMS：1 GB 超のマスター（単一 PUT の実用上限） | アップロード・検査・変換が完了 | 未 |

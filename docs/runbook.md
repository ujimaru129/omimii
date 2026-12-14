# 運用手順（監視・障害・復元）

ADR-0014。監視の設定と通知先は運営者が用意する（operator-setup.md 8）。

## 監視
| 対象 | 頻度 | 異常 | 通知 |
|---|---|---|---|
| `GET https://<web>/api/health` | 1 分 | 200 以外が 3 回続く | すぐ（電話・チャット） |
| `GET https://<web>/api/internal/ops-status`（`Authorization: Bearer <CRON_SECRET>`） | 5 分 | 503（`page` の警告あり） | すぐ |
| 同上の本文 `alerts[].severity = "ticket"` | 1 日 1 回 | 件数 > 0 | 当日中（チャット） |
| ログの `billing needs attention` | 随時 | 出現 | チャット |
| cron `POST /api/internal/billing-drain` | 毎分 | 失敗・未実行 | ops-status の `stuck_events` で検知 |

## 警告ごとの対応
| code | 重さ | 意味 | 対応 |
|---|---|---|---|
| `dead_events` | page | 決済通知が最大回数失敗して止まった | 管理画面「注文・返金」→ 決済通知 → 内容を確認（商品 ID の登録漏れが多い）→ 直してから「再実行」 |
| `stuck_events` | page | 通知が 15 分以上処理されない | cron（billing-drain）が動いているか、データベースに接続できるかを確認。`/api/health` も確認 |
| `stuck_deletions` | page | 退会の処理が終わらない／失敗した | 個人データが残っている可能性。ログで原因を確認し、Supabase Auth の利用者削除をやり直す（ADR-0008） |
| `stale_checkouts` | ticket | Web の決済が 1 時間以上確定しない | 多くは決済画面の放置で、照合 cron が期限切れとして閉じる。増え続けるなら Stripe の状態と webhook の設定を確認 |
| `needs_review` | ticket | 一部返金・所有者の衝突など | 管理画面「注文・返金」の要確認から判断（ADR-0012） |
| `stuck_jobs` / `failed_jobs` | ticket | 音源・写真の変換が止まった／失敗した（写真集の購入者用の透かし入りコピーを含む） | 変換ワーカーが動いているか、元の音源の形式（48kHz / 24bit / ステレオ）を確認し、管理画面から再アップロード。透かし入りコピー（`photo_mark`）の失敗は、購入者が写真集を開くと 5 分後から作り直しを依頼する。続くときはワーカーのログ（R2 の読み書き・容量）を確認 |
| `notify_backlog` | ticket | 新作のお知らせが時刻を 30 分過ぎても送られていない | cron（notifications-run）が 5 分ごとに動いているか、その応答（`PUSH_SENDER` 未設定は 500）を確認（ADR-0019） |
| `notify_failed` | ticket | お知らせの送信に失敗した／結果が不明（24 時間以内） | ログの `push send failed`・`push receipt error` を確認。Expo のアクセストークン・APNs / FCM の認証情報の期限切れが多い。不明（`worker_lost`）は再送しない仕様 |

## 写真集の写真が流出したとき（ADR-0021）
1. 流出した写真をできるだけ元の大きさで保存する（スクリーンショットより、投稿された画像そのもの）。
2. `pnpm --filter @mimii/transcode mark-read <写真> reveal.png` を実行する。`found: true` なら `code`（例 `K7Q2-M9XD`）と `confidence`・`corner` が出る。
3. 読めない、または確かめるとき：どの作品のどの写真かを特定し、R2 の private バケットから透かしの無い閲覧用 `photos/<作品 ID>/<写真 ID>/view.jpg` を取り、`--original view.jpg` を付けて実行する。`reveal.png` に文字が浮かび上がる。
4. 管理画面「注文・返金」で `K7Q2-M9XD` の形で検索する（監査ログには種類と件数だけ残る）。注文の詳細の「写真集の購入コード」で一致を確認する。
5. **コードだけで断定しない**。左上・右下（`corner: both` か、それぞれ同じコード）で読めるか、`--original` 付きで `confidence` が高いか（目安 0.8 以上）を確かめる。対応（規約に基づく連絡・注文の取り消し・削除の申し立て）は運営者が判断し、経緯を記録する。注文を取り消すと（`revoked`）その人の写真集は閉じ、コピーも削除される。
6. 切り抜き・強い縮小・画面の撮り直しでは読めないことがある（ADR-0021 の限界）。

## 障害時の表示
- アプリ・Web は通信を 20 秒で打ち切り、再試行を案内する。決済の確認中は「決済を確認しています」と案内し、反映は照合 cron が後から行う（ADR-0012）。
- 決済会社が応答しない時は 503（`unavailable`）。購入の権利は付与しない（確認できるまで待つ）。

## バックアップと復元
- 本番：Supabase の日次バックアップと PITR（運営者が有効化、operator-setup.md 5）。音源・画像は R2（バケットのバージョニングは運営者判断、open-questions）。
- 演習（四半期ごと、または大きな migration の前）：
  1. Supabase で PITR から**新しいプロジェクト**に復元する（本番を上書きしない）
  2. `SOURCE_URL=<復元したプロジェクトの接続文字列> TARGET_ADMIN_URL=<作業用の Postgres> bash scripts/restore-drill.sh`
  3. 出力の `restore drill: ok`、各テーブルの `same`、所要時間を記録する（RTO の実績）
- ローカルでの実行例（2026-12-17、デモデータ）：dump 161ms（272KB）、restore 313ms、注文 191・権利 262・決済通知 6・作品 30・監査 9 件がすべて一致、関数 4 個あり、RLS・権限は維持

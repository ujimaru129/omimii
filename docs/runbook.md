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
| `stuck_jobs` / `failed_jobs` | ticket | 音源の変換が止まった／失敗した | 変換ワーカーが動いているか、元の音源の形式（48kHz / 24bit / ステレオ）を確認し、管理画面から再アップロード |
| `notify_backlog` | ticket | 新作のお知らせが時刻を 30 分過ぎても送られていない | cron（notifications-run）が 5 分ごとに動いているか、その応答（`PUSH_SENDER` 未設定は 500）を確認（ADR-0019） |
| `notify_failed` | ticket | お知らせの送信に失敗した／結果が不明（24 時間以内） | ログの `push send failed`・`push receipt error` を確認。Expo のアクセストークン・APNs / FCM の認証情報の期限切れが多い。不明（`worker_lost`）は再送しない仕様 |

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

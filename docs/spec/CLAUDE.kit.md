# Claude Code 実装指示
あなたは mimii. のリードエンジニア。README/SPEC/PAYMENT/API/schema/QA/SOURCES を最初に読み、矛盾・未確定項目を列挙し、ADRを作成してからPhase0を開始する。既存リポジトリがあれば先に調査。ブランドは設定可能な仮称。機密鍵や実在タレント素材を作らない。

## 最初のタスク
1. 現行のExpo/RevenueCat/Next.js/Supabase互換性を公式資料で確認し、バージョンを固定。pnpm workspace、TypeScript strict、lint/test/CI、.env.example（秘密なし）。
2. schema.sqlをレビューし、必要な列・制約・トランザクション・ロール別サーバー認可・公開ゲート・ジョブテーブルをmigrationとして補完。SQLは未検証の下書き。Supabase localで実行し、権限・重複・返金テストを追加。SKU固定の競合をロック等で防ぐ。ユーザー削除時の保持と匿名化を設計。
3. 匿名の架空キャスト5人、25トラック、5セットをseed。音声は合成テストトーンのみ。画像はプレースホルダー。実価格・購入成功を偽装しない。
4. Phase0の実機PoCを先に作る。課金はsandbox、音声は10/180分、バックグラウンド・range・タイマー・復元。必要な運営者設定は手順書に分離。
5. QA.mdに沿ってPhase1を小さなコミットに分ける。変更のたび lint/typecheck/unit/integration を実行。未テストは明記。

## 厳守
- クライアントが購入済みと主張してもgrantを作らない。署名確認済webhook＋サーバー照合でのみ付与。返金と順不同イベントをテスト。
- service role、Stripe secret、R2 credentials、RevenueCat secretはサーバーだけ。RLS default deny。管理画面のボタン非表示は認可ではない。
- フル音源をpublic bucketに置かない。匿名試聴は独立短尺。音声をAI学習/複製しない。
- 実装できないSDK機能を成功したふりにしない。代替案と検証結果をADRに記録。
- 本番課金、本番デプロイ、実データアップロードは運営者承認まで行わない。
- 外部決済誘導、月額、写真集ビューア、事務所ポータルはPhase1から除外。機能フラグは初期OFF。

## 完了時に出すもの
実行可能なコード、migration/seed、環境設定手順、API契約更新、ローカル起動手順、テスト結果、実機検証記録、残課題、ストア設定チェックリスト。最初の報告はリポジトリ構成・ADR・Phase0の実装/検証状況まで。

# 受入マトリクス（QA.md T01〜T28）の対応表

リリースゲート「全 P0 テスト合格」の確認用。**自動**＝CI（`pnpm test`）で毎回実行するテスト、**実機**＝実機・実ストアでしか確かめられない部分（`apps/mobile/e2e/` と `docs/phase0/verification.md`）。
実機の列が「未」のものは、自動テストだけでは合格扱いにしない。

| ID | 操作 | 自動テスト | 実機での確認 |
|---|---|---|---|
| T01 | ゲストで商品閲覧・試聴 | server `access.test.ts` T01、`catalog.test.ts`（seed をゲストで閲覧） | e2e `01-browse-preview.yaml`：未 |
| T02 | 未購入者が track ID を推測 | server `access.test.ts` T02 | 不要（サーバーで完結） |
| T03 | 他人の JWT・改変 JWT | server `access.test.ts` T03 | 不要 |
| T04 | 10 分単品購入 | server `billing.test.ts` T04 | sandbox 購入（e2e `03`、verification D 系）：未 |
| T05 | 5 本セット購入 | server `billing.test.ts` T05 | 同上：未 |
| T06 | 単品後セット購入 | server `billing.test.ts` T06＋T07 | 重複の注意表示：未 |
| T07 | セット返金・単品残存 | server `billing.test.ts` T06＋T07、`catalog.test.ts` T07/T20 | ストアでの返金操作：未 |
| T08 | 決済キャンセル・保留 | server `billing.test.ts` T08 | ストアの保留（Ask to Buy など）：未 |
| T09 | webhook 二重・順不同 | server `billing.test.ts` T09、`billing-ops.test.ts`（照合・再実行） | 不要 |
| T10 | 購入直後にアプリ強制終了 | server `billing.test.ts` T10/T11（sync で復元） | 実機：未 |
| T11 | 別端末で同一アカウント | server `billing.test.ts` T10/T11、`catalog.test.ts` T11/T21 | 実機 2 台：未 |
| T12 | 別アカウントで復元 | server `billing.test.ts` T12 | 実機：未 |
| T13 | Web で購入しアプリ起動 | server `billing.test.ts` T13 | 実機：未 |
| T14 | 販売停止 | server `access.test.ts` T14、`playback.test.ts`（契約終了） | 不要 |
| T15 | 期限切れ URL・範囲外 range | media worker `handler.test.ts` T15 | 実 Worker（R2）：未 |
| T16 | 180 分音源の中間へシーク | media worker `handler.test.ts` T16（range 読み出し） | 実機の再生：Phase0 で未 |
| T17 | ロック・電話・イヤホン抜去 | なし（OS の音声セッション） | **実機のみ**：未 |
| T18 | タイマー設定後ロック | domain `domain.test.ts` T18（フェード計算） | ロック中の停止：未 |
| T19 | DL 後に機内モード | server `access.test.ts` T19/T20、domain ライセンス検証 | 実機：未 |
| T20 | 返金後オンライン同期 | server `access.test.ts` T19/T20、`catalog.test.ts` T07/T20 | 実機：未 |
| T21 | ログアウト・別アカウント | server `catalog.test.ts` T11/T21、domain T21（ライセンスは利用者＋端末に結び付く） | 実機（DL の削除）：未 |
| T22 | editor で精算・契約変更 | server `access.test.ts`・`admin.test.ts` T22、`insights.test.ts`（売上も 403） | 不要 |
| T23 | 契約切れ・QC 未済で公開 | server `access.test.ts`・`admin.test.ts` T23 | 不要 |
| T24 | webhook 偽造 | server `billing.test.ts` T24 | 不要 |
| T25 | sandbox 購入→本番 | server `billing.test.ts`・`catalog.test.ts` T25、domain T25 | 不要 |
| T26 | 退会 | server `access.test.ts` T26 | 実機（再認証メール）：未 |
| T27 | 低速通信・容量不足 | domain `resilience.test.ts`（通信の期限・DL 前の容量と回線の判定）、server `resilience.test.ts`（決済会社の応答待ちに上限） | 実機（実際の容量不足・回線切替）：未 |
| T28 | 画面読み上げ・文字拡大 | Web：axe（WCAG 2.1 AA）で主要画面を検査（`docs/phase1/a11y.md`） | VoiceOver / TalkBack・文字サイズ最大：未 |

## まとめ
- 自動テストがないのは T17 だけ（OS の機能のため実機でしか確認できない）。
- T04〜T13 の購入系は、サーバー側の判断（付与・返金・照合）は自動テスト済み。ストアの画面・通知の実物は sandbox で未確認（RevenueCat のイベント形式は記憶ベース、open-questions C1〜C3）。

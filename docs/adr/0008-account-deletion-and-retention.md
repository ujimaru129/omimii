# ADR-0008 退会・データ保持

- 状態: 暫定（法定保存年限は要法務確認：open-questions B6）

## 決定
`DELETE /v1/account`（直近 5 分以内の再認証が必要、T26）：
1. `begin_account_deletion`：退会リクエスト行を作成し、推し・再生位置・プロフィールを削除、DL ライセンスを失効
2. Supabase Admin API で auth ユーザー削除 → orders / purchase_grants の `user_id` は FK により NULL（匿名化）。注文自体は会計目的で保持
3. `complete_account_deletion`：リクエスト行の user_id も NULL に
- ストアでの返金とは無関係である旨を事前警告（M01）。
- RevenueCat 顧客・Stripe 顧客の削除/匿名化は Phase1 で追加（各社 API 仕様の確認後）。
- 失敗時はリクエストが `requested` のまま残り、再実行可能。

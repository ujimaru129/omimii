# ADR-0007 オフライン再生ライセンス

- 状態: 採用（期間・端末数は仮説）

## 決定
- `POST /v1/media/license` は権利確認後、`device_licenses` に記録し **Ed25519 署名**の `L1.<payload>.<sig>` を返す。アプリは公開鍵のみ保持（`@noble/ed25519` ＋ `@noble/hashes` で RN でも同期検証可能）。
- ペイロード：license id、user、track、asset id / version、device id、環境、iat、exp（既定 7 日）。
- 端末時刻巻き戻し対策：アプリは「最後に観測した信頼時刻（サーバー時刻・過去最大のローカル時刻）」を SecureStore に保存し、`max(now, highWater)` で期限判定。巻き戻しが許容幅（10 分）を超えたら `clock_rollback` で再オンライン要求。
- 返金時は該当端末ライセンスを DB で失効し、更新を拒否（T20）。オフライン中の即時失効は不可能（SPEC どおり）。
- 同時有効端末は 5（仮）。
- ログアウト時は端末内のファイル・ライセンス・鍵を削除（Phase1 実装、T21）。

## 未実装（Phase1）
DL ファイルの暗号化（鍵を Keychain/Keystore）、DL 管理 UI（L03）、容量不足処理（T27）。

# ADR-0007 オフライン再生ライセンス

- 状態: 採用（期間・端末数は仮説）

## 決定
- `POST /v1/media/license` は権利確認後、`device_licenses` に記録し **Ed25519 署名**の `L1.<payload>.<sig>` を返す。アプリは公開鍵のみ保持（`@noble/ed25519` ＋ `@noble/hashes` で RN でも同期検証可能）。
- ペイロード：license id、user、track、asset id / version、device id、環境、iat、exp（既定 7 日）。
- 端末時刻巻き戻し対策：アプリは「最後に観測した信頼時刻（サーバー時刻・過去最大のローカル時刻）」を SecureStore に保存し、`max(now, highWater)` で期限判定。巻き戻しが許容幅（10 分）を超えたら `clock_rollback` で再オンライン要求。
- 返金時は該当端末ライセンスを DB で失効し、更新を拒否（T20）。オフライン中の即時失効は不可能（SPEC どおり）。
- 同時有効端末は 5（仮）。
- ログアウト時は端末内のファイル・ライセンス・鍵を削除（Phase1 実装、T21）。

## 実装状況（2026-12-11）
- 実装済み（`apps/mobile/src/downloads.tsx`、`app/downloads.tsx`）：DL 管理 UI（L03）、Wi-Fi のみ設定、空き容量チェック（T27：必要量＋200MB）、ライセンスの自動更新（残り 3 日未満・フォアグラウンド復帰時）、更新が 403/409 なら端末から削除（T20）、ログアウト時の全削除（T21）、信頼時刻の high-water を SecureStore に保存
- 保存先はアプリ専用の document ディレクトリ（`downloads/<userId>/`）。**ファイル自体の暗号化は未実装**：SPEC 6 の「可能なら」に該当。ライセンス検証で再生可否は制御しているが、端末を root/脱獄すればファイルは取り出せる。Phase1 リリース前に「AES 暗号化して再生時に復号（ストリーミング復号が必要）」か「現状で許容」かを運営者と決める（open-questions に記録）
- **未検証（実機）**：バックグラウンド中の DL 継続、iCloud / Google バックアップからの除外、ストレージ逼迫時の挙動

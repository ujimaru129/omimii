# ADR-0005 モバイル音声再生（Phase0 PoC）

- 状態: **暫定**。実機検証で可否判断（docs/phase0/verification.md）

## 決定
expo-audio（SDK 58, ~58.0.12）を第一候補とし development build で検証する。

npm パッケージの型定義・ネイティブソースで確認した事実：
- `setAudioModeAsync({ shouldPlayInBackground: true, interruptionMode: "doNotMix", playsInSilentMode: true })`
- `player.setActiveForLockScreen(true, metadata, { showSeekForward, showSeekBackward, seekForwardIntervalSeconds, ... })`。lock screen 有効時は interruptionMode が `doNotMix` 系である必要
- **Android はロック画面コントロールを有効にしないとバックグラウンド再生が約3分で停止**（型定義の注記）。設定プラグイン `enableBackgroundPlayback`（既定 true）で `FOREGROUND_SERVICE_MEDIA_PLAYBACK` を付与
- イヤホン抜去：Android は ExoPlayer `setHandleAudioBecomingNoisy(true)`、iOS は route change（oldDeviceUnavailable）を処理
- 設定プラグインは既定でマイク権限を追加するため `microphonePermission: false` / `recordAudioAndroid: false` を指定
- `player.replace(source)` と `seekTo(seconds)` でチケット更新後に同位置から再開

## リスクと判定基準
| リスク | 判定 | 代替 |
|---|---|---|
| `AudioSource.headers` が全 Range リクエストに付かない（ヘッダー方式のチケット） | D2b で 401/403 が出ない | URL 方式（`/m/<ticket>`）にフォールバックし、ログの URL マスキングを Cloudflare 側で設定 |
| チケット更新時の `replace` で音切れ | 体感 1 秒未満なら可 | チケット TTL を 10–15 分へ延長（上限 15 分）／Authorization ヘッダー方式（`AudioSource.headers`）で URL を固定 |
| バックグラウンドで JS タイマーが止まりスリープタイマーが効かない | 90 分タイマーがロック中に±5 秒で停止 | ネイティブ側タイマー（Expo Module 自作）または react-native-track-player |
| 180 分ファイルのシーク精度・初回再生時間 | 中間シークが 3 秒以内、全体 DL なし（サーバー側は Range 確認済み） | HLS 化（SPEC 6 の想定どおり） |
| 両 OS のロック画面・通知コントロール | ±15 秒・再生/停止が動作 | react-native-track-player |
いずれか不合格なら本 ADR を更新し、代替ライブラリの比較 ADR を追加する。

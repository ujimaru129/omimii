import Constants from "expo-constants";
import { router } from "expo-router";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { signOut, useAuth } from "../../src/auth";
import { restorePurchases, storeAvailable, supportId } from "../../src/billing";
import { Banner, Divider, formatBytes, Row, SwitchRow } from "../../src/components";
import { useDownloads } from "../../src/downloads";
import { errorMessage } from "../../src/hooks";
import { usePrefs } from "../../src/prefs";
import { theme } from "../../src/theme";
import { Body, Button, Card, H2, s, Sub } from "../../src/ui";

/**
 * M01 マイページ: account, purchases (restore/sync), settings, downloads, support & legal, 退会.
 * 購入の復元 re-reads store receipts and asks the server to verify them; nothing is granted on the
 * client's word. A purchase made with another store account cannot be restored here (T12).
 */
type RestoreMsg = { tone: "info" | "warn"; text: string };

export default function Me() {
  const { signedIn, email, ready, userId } = useAuth();
  const { prefs, setPref } = usePrefs();
  const downloads = useDownloads();
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState<RestoreMsg | null>(null);
  const version = Constants.expoConfig?.version ?? "";

  async function restore() {
    if (!userId) return;
    setRestoring(true);
    setRestoreMsg(null);
    try {
      const r = await restorePurchases(userId);
      setRestoreMsg(
        r === "verified"
          ? { tone: "info", text: "購入情報を確認しました。ライブラリに反映されています。見つからない場合は、購入時と同じストアアカウントでサインインしているかご確認ください。" }
          : { tone: "warn", text: `ストアの確認に時間がかかっています。しばらくしてからライブラリをご確認ください。解決しない場合はサポートIDをお知らせください：${supportId(userId)}` },
      );
    } catch (e) {
      setRestoreMsg({ tone: "warn", text: `復元できませんでした。${errorMessage(e)}` });
    } finally {
      setRestoring(false);
    }
  }

  return (
    <ScrollView style={s.screen} contentContainerStyle={[s.pad, { paddingBottom: theme.space(6) }]}>
      <Card>
        <H2>アカウント</H2>
        {!ready ? <Sub>確認中…</Sub> : signedIn ? <Body>{email ?? "ログイン中"}</Body> : <Sub>ログインすると購入した作品をどの端末でも聴けます。</Sub>}
        {signedIn ? null : <Button label="ログイン / 新規登録" onPress={() => router.push("/login")} />}
      </Card>

      {signedIn ? (
        <Card>
          <H2>購入</H2>
          <Row
            label={restoring ? "確認中…" : "購入の復元"}
            detail="購入した作品が表示されない時に"
            disabled={restoring || !storeAvailable}
            onPress={() => void restore()}
          />
          {!storeAvailable ? <Sub>この環境ではストア決済を利用できません。</Sub> : null}
          {restoreMsg ? <Banner tone={restoreMsg.tone}>{restoreMsg.text}</Banner> : null}
          <Sub>別のApple ID / Googleアカウントで購入した作品は復元できません。</Sub>
        </Card>
      ) : null}

      <Card>
        <H2>再生とダウンロード</H2>
        <Row label="ダウンロード" detail={downloads.entries.length ? `${downloads.entries.length}件・${formatBytes(downloads.usedBytes)}` : "なし"} onPress={() => router.push("/downloads")} disabled={!signedIn} />
        <Divider />
        <SwitchRow label="Wi-Fi接続時のみダウンロード" value={prefs.wifiOnlyDownloads} onChange={(v) => setPref("wifiOnlyDownloads", v)} />
      </Card>

      <Card>
        <H2>サポート・規約</H2>
        <Row label="お問い合わせ" onPress={() => router.push("/legal/contact")} />
        <Divider />
        <Row label="利用規約" onPress={() => router.push("/legal/terms")} />
        <Divider />
        <Row label="プライバシーポリシー" onPress={() => router.push("/legal/privacy")} />
        <Divider />
        <Row label="特定商取引法に基づく表記" onPress={() => router.push("/legal/tokushoho")} />
        {signedIn ? <Sub>{`サポートID：${supportId(userId)}`}</Sub> : null}
      </Card>

      {signedIn ? (
        <View style={{ gap: theme.space(1) }}>
          <Button
            label="ログアウト"
            kind="secondary"
            busy={busy}
            accessibilityHint="この端末のダウンロードも削除されます"
            onPress={async () => {
              setBusy(true);
              try {
                await signOut();
              } finally {
                setBusy(false);
              }
            }}
          />
          <Sub>ログアウトすると、この端末のダウンロードは削除されます。</Sub>
          <Row label="退会" danger onPress={() => router.push("/account/delete")} />
        </View>
      ) : null}

      {__DEV__ ? <Row label="Phase0 PoC 画面（開発用）" onPress={() => router.push("/poc")} /> : null}
      <Sub>{`バージョン ${version}`}</Sub>
    </ScrollView>
  );
}

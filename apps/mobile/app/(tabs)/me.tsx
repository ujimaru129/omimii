import type { EmailSettings } from "@mimii/domain";
import Constants from "expo-constants";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { api } from "../../src/api";
import { signOut, useAuth } from "../../src/auth";
import { restorePurchases, storeAvailable, supportId } from "../../src/billing";
import { Banner, formatBytes, Row, RowGroup, SwitchRow, TabHeader } from "../../src/components";
import { useDownloads } from "../../src/downloads";
import { errorMessage } from "../../src/hooks";
import { useNotificationSettings } from "../../src/notifications";
import { useShopAvailable } from "../../src/shop";
import { usePrefs } from "../../src/prefs";
import { MarumieRows } from "../../src/marumie";
import { FONT_JP_BOLD, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Button, s, Sub } from "../../src/ui";

/**
 * M01 Me (マイページ, A 白 ADR-0048 §5): the big title, who is signed in, then groups of plain rows
 * (a small grey label, 15 text, hairlines): 購入, ショップ, お知らせ, アプリ, MARUMIE, このアプリについて;
 * ログアウト (white, red text, hairline border) and 退会 at the end.
 * 購入の復元 re-reads store receipts and asks the server to verify them; nothing is granted on the
 * client's word. A purchase made with another store account cannot be restored here (T12).
 */
type RestoreMsg = { tone: "info" | "warn"; text: string };

/**
 * Order e-mails (ADR-0033). Shown only when the server has them on and some order e-mail can reach this
 * user (`applies`). The wording never mentions gifts or the Web.
 */
function useEmailSettings(signedIn: boolean) {
  const [settings, setSettings] = useState<EmailSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const reload = useCallback(async () => {
    if (!signedIn) return setSettings(null);
    try {
      setSettings(await api.emailSettings());
    } catch {
      setSettings(null);
    }
  }, [signedIn]);
  async function save(updates: boolean) {
    if (!settings) return;
    const before = settings;
    setSettings({ ...settings, updates });
    setSaving(true);
    setError(null);
    try {
      setSettings(await api.saveEmailSettings(updates));
    } catch (e) {
      setSettings(before);
      setError(`保存できませんでした。${errorMessage(e)}`);
    } finally {
      setSaving(false);
    }
  }
  return { settings, error, saving, reload, save };
}

export default function Me() {
  const { signedIn, email, ready, userId } = useAuth();
  const { prefs, setPref } = usePrefs();
  const downloads = useDownloads();
  const notifications = useNotificationSettings();
  const shop = useShopAvailable();
  const reloadNotifications = notifications.reload;
  const mail = useEmailSettings(signedIn);
  const reloadMail = mail.reload;
  useFocusEffect(
    useCallback(() => {
      void reloadNotifications();
      void reloadMail();
    }, [reloadNotifications, reloadMail]),
  );
  const showMail = signedIn && mail.settings?.applies === true;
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
    <ScrollView style={s.screen} contentContainerStyle={{ paddingHorizontal: theme.space(2.5), paddingBottom: TAB_SCREEN_BOTTOM, gap: 28 }}>
      <TabHeader title="Me">
        {!ready ? <Sub>確認中…</Sub> : signedIn ? (
          <View style={{ gap: 2 }}>
            <Text style={[s.body, { fontFamily: FONT_JP_BOLD, fontSize: 15 }]} numberOfLines={1}>{email ?? "ログイン中"}</Text>
            <Sub>ログイン中</Sub>
          </View>
        ) : (
          <View style={{ gap: theme.space(1.5) }}>
            <Sub>ログインすると、買った作品をほかの端末でも聴けます。</Sub>
            <Button label="ログイン / 新規登録" onPress={() => router.push("/login")} />
          </View>
        )}
      </TabHeader>

      {signedIn ? (
        <RowGroup label="購入">
          <Row
            label={restoring ? "確認中…" : "購入の復元"}
            detail="買った作品がライブラリにないときに"
            disabled={restoring || !storeAvailable}
            onPress={() => void restore()}
          />
          {!storeAvailable ? <Note>この環境ではストアでのお支払いを利用できません。</Note> : null}
          {restoreMsg ? <View style={{ marginTop: 8 }}><Banner tone={restoreMsg.tone}>{restoreMsg.text}</Banner></View> : null}
          <Note>別のApple ID / Googleアカウントで購入した作品は復元できません。</Note>
        </RowGroup>
      ) : null}

      {shop ? (
        <RowGroup label="ショップ">
          <Row label="グッズ・くじ" onPress={() => router.push("/shop")} />
          {signedIn ? <Row label="ショップのご注文" onPress={() => router.push("/shop/orders")} /> : null}
          {signedIn ? <Row label="くじの特典" onPress={() => router.push("/shop/prizes")} /> : null}
        </RowGroup>
      ) : null}

      {signedIn && (notifications.available || showMail) ? (
        <RowGroup label="お知らせ">
          {notifications.available ? (
            <Row
              label="お知らせ設定"
              value={notifications.settings?.enabled ? `オン・${notifications.settings.quietStart}〜${notifications.settings.quietEnd}は鳴らさない` : "オフ"}
              onPress={() => router.push("/notifications")}
            />
          ) : null}
          {showMail && mail.settings ? (
            <>
              <SwitchRow
                label="ご注文のお知らせをメールで受け取る"
                detail={mail.settings.hasAddress ? "アプリのお知らせが届いたときは送りません" : "メールアドレスが登録されていません"}
                value={mail.settings.updates}
                disabled={mail.saving || !mail.settings.hasAddress}
                onChange={(v) => void mail.save(v)}
              />
              <Note>広告のメールは送りません。</Note>
              {mail.error ? <View style={{ marginTop: 8 }}><Banner tone="warn">{mail.error}</Banner></View> : null}
            </>
          ) : null}
        </RowGroup>
      ) : null}

      <RowGroup label="アプリ">
        {/* Signed out there is nothing to manage: the row is hidden rather than greyed out (A42). */}
        {signedIn ? <Row label="ダウンロード" value={downloads.entries.length ? `${downloads.entries.length}件・${formatBytes(downloads.usedBytes)}` : "なし"} onPress={() => router.push("/downloads")} /> : null}
        <SwitchRow label="Wi-Fiのときだけダウンロード" value={prefs.wifiOnlyDownloads} onChange={(v) => setPref("wifiOnlyDownloads", v)} />
      </RowGroup>

      <MarumieRows />

      <RowGroup label="このアプリについて">
        <Row label="お問い合わせ" onPress={() => router.push("/legal/contact")} />
        <Row label="利用規約" onPress={() => router.push("/legal/terms")} />
        <Row label="プライバシーポリシー" onPress={() => router.push("/legal/privacy")} />
        <Row label="特定商取引法に基づく表記" onPress={() => router.push("/legal/tokushoho")} />
        {__DEV__ ? <Row label="Phase0 PoC 画面（開発用）" onPress={() => router.push("/poc")} /> : null}
        <Row label="バージョン" value={version} />
        {signedIn ? <Row label="サポートID" value={supportId(userId)} /> : null}
      </RowGroup>

      {signedIn ? (
        <View style={{ gap: theme.space(1) }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="ログアウト"
            accessibilityHint="この端末のダウンロードも削除されます"
            accessibilityState={{ busy }}
            disabled={busy}
            onPress={async () => {
              setBusy(true);
              try {
                await signOut();
              } finally {
                setBusy(false);
              }
            }}
            style={({ pressed }) => ({ minHeight: 48, borderRadius: 10, backgroundColor: pressed ? theme.hover : theme.surface, borderWidth: 1, borderColor: theme.line, alignItems: "center", justifyContent: "center", opacity: busy ? 0.5 : 1 })}
          >
            <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 15, color: theme.danger }}>{busy ? "ログアウト中…" : "ログアウト"}</Text>
          </Pressable>
          <Sub>ログアウトすると、この端末のダウンロードは削除されます。</Sub>
          <RowGroup style={{ marginTop: theme.space(2) }}>
            <Row label="退会" danger onPress={() => router.push("/account/delete")} />
          </RowGroup>
        </View>
      ) : null}
    </ScrollView>
  );
}

/** A quiet note under a row (12, sub). */
function Note({ children }: { children: string }) {
  return <Text style={[s.sub, { paddingTop: 8 }]}>{children}</Text>;
}

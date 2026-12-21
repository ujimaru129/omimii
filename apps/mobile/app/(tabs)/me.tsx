import { Ionicons } from "@expo/vector-icons";
import type { EmailSettings } from "@mimii/domain";
import Constants from "expo-constants";
import { router, useFocusEffect } from "expo-router";
import { type ReactNode, useCallback, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { api } from "../../src/api";
import { signOut, useAuth } from "../../src/auth";
import { restorePurchases, storeAvailable, supportId } from "../../src/billing";
import { Banner, formatBytes, Row, SwitchRow, TabHeader } from "../../src/components";
import { useDownloads } from "../../src/downloads";
import { errorMessage } from "../../src/hooks";
import { useNotificationSettings } from "../../src/notifications";
import { useShopAvailable } from "../../src/shop";
import { usePrefs } from "../../src/prefs";
import { glassStyle } from "../../src/glass";
import { FONT_JP_BOLD, FONT_NUM_BOLD, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Button, s, Sub } from "../../src/ui";

/**
 * M01 Me (マイページ): account, purchases (restore/sync), settings, downloads, support & legal, 退会.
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
    <ScrollView style={s.screen} contentContainerStyle={{ paddingHorizontal: theme.space(2.5), paddingBottom: TAB_SCREEN_BOTTOM, gap: theme.space(3) }}>
      <TabHeader title="Me" />
      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(2) }}>
        {signedIn ? (
          <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: theme.accent, alignItems: "center", justifyContent: "center" }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Text style={{ color: theme.onAccent, fontFamily: FONT_NUM_BOLD, fontSize: 22 }}>{(email?.[0] ?? "・").toUpperCase()}</Text>
          </View>
        ) : (
          // Signed out: a person icon, not a question mark (A39).
          <View style={{ width: 56, height: 56, borderRadius: 28, ...glassStyle, alignItems: "center", justifyContent: "center" }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            <Ionicons name="person-outline" size={26} color={theme.sub} />
          </View>
        )}
        <View style={{ flex: 1, gap: 2 }}>
          {!ready ? <Sub>確認中…</Sub> : signedIn ? (
            <>
              <Text style={[s.body, { fontFamily: FONT_JP_BOLD, fontSize: 15 }]} numberOfLines={1}>{email ?? "ログイン中"}</Text>
              <Sub>ログイン中</Sub>
            </>
          ) : (
            <Sub>ログインすると購入した作品をどの端末でも聴けます。</Sub>
          )}
        </View>
      </View>
      {ready && !signedIn ? <Button label="ログイン / 新規登録" onPress={() => router.push("/login")} /> : null}

      {signedIn ? (
        <Section title="購入">
          <Row
            label={restoring ? "確認中…" : "購入の復元"}
            icon="refresh-circle-outline"
            detail="購入した作品が表示されない時に"
            disabled={restoring || !storeAvailable}
            onPress={() => void restore()}
          />
          {!storeAvailable ? <Sub>この環境ではストアでのお支払いを利用できません。</Sub> : null}
          {restoreMsg ? <Banner tone={restoreMsg.tone}>{restoreMsg.text}</Banner> : null}
          <Sub>別のApple ID / Googleアカウントで購入した作品は復元できません。</Sub>
        </Section>
      ) : null}

      {shop ? (
        <Section title="ショップ">
          <Row label="グッズ・くじ" icon="bag-handle-outline" onPress={() => router.push("/shop")} />
          {signedIn ? <Row label="ショップのご注文" icon="cube-outline" onPress={() => router.push("/shop/orders")} /> : null}
          {signedIn ? <Row label="くじの特典" icon="gift-outline" onPress={() => router.push("/shop/prizes")} /> : null}
        </Section>
      ) : null}

      {signedIn && (notifications.available || showMail) ? (
        <Section title="お知らせ">
          {notifications.available ? (
            <Row
              label="お知らせ設定"
              icon="notifications-outline"
              detail={notifications.settings?.enabled ? `オン・おやすみ時間 ${notifications.settings.quietStart}〜${notifications.settings.quietEnd}` : "オフ"}
              onPress={() => router.push("/notifications")}
            />
          ) : null}
          {showMail && mail.settings ? (
            <>
              <SwitchRow
                label="ご注文のお知らせをメールで受け取る"
                icon="mail-outline"
                detail={mail.settings.hasAddress ? "アプリのお知らせが届いたときは送りません" : "メールアドレスが登録されていません"}
                value={mail.settings.updates}
                disabled={mail.saving || !mail.settings.hasAddress}
                onChange={(v) => void mail.save(v)}
              />
              <Sub>広告のメールは送りません。</Sub>
              {mail.error ? <Banner tone="warn">{mail.error}</Banner> : null}
            </>
          ) : null}
        </Section>
      ) : null}

      <Section title="再生とダウンロード">
        {/* Signed out there is nothing to manage: the row is hidden rather than greyed out (A42). */}
        {signedIn ? <Row label="ダウンロード" detail={downloads.entries.length ? `${downloads.entries.length}件・${formatBytes(downloads.usedBytes)}` : "なし"} onPress={() => router.push("/downloads")} icon="download-outline" /> : null}
        <SwitchRow label="Wi-Fi接続時のみダウンロード" icon="wifi-outline" value={prefs.wifiOnlyDownloads} onChange={(v) => setPref("wifiOnlyDownloads", v)} />
      </Section>

      <Section title="サポート・規約">
        <Row label="お問い合わせ" icon="chatbubble-ellipses-outline" onPress={() => router.push("/legal/contact")} />
        <Row label="利用規約" icon="document-text-outline" onPress={() => router.push("/legal/terms")} />
        <Row label="プライバシーポリシー" icon="shield-checkmark-outline" onPress={() => router.push("/legal/privacy")} />
        <Row label="特定商取引法に基づく表記" icon="receipt-outline" onPress={() => router.push("/legal/tokushoho")} />
        {signedIn ? <Sub>{`サポートID：${supportId(userId)}`}</Sub> : null}
      </Section>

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
          <View style={[s.card, { paddingVertical: 0, marginTop: theme.space(2) }]}>
            <Row label="退会" icon="person-remove-outline" danger onPress={() => router.push("/account/delete")} />
          </View>
        </View>
      ) : null}

      {__DEV__ ? <Row label="Phase0 PoC 画面（開発用）" onPress={() => router.push("/poc")} /> : null}
      <Sub>{`バージョン ${version}`}</Sub>
    </ScrollView>
  );
}

/** A heading (17 / 700) over a glass card of rows (ADR-0042). */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: theme.space(1) }}>
      <Text style={s.h2} accessibilityRole="header">{title}</Text>
      <View style={[s.card, { paddingVertical: 4, gap: 2 }]}>{children}</View>
    </View>
  );
}

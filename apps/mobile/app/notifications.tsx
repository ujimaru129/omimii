import type { NotificationSettings, NotificationSettingsUpdate } from "@mimii/domain";
import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Linking, Platform, ScrollView, Text, View } from "react-native";
import { errorMessage } from "../src/hooks";
import { Banner, Row, SwitchRow } from "../src/components";
import {
  deviceRegistered,
  deviceTimeZone,
  disablePushOnThisDevice,
  enablePushOnThisDevice,
  pushPermission,
  type PushPermission,
  useNotificationSettings,
} from "../src/notifications";
import { api } from "../src/api";
import { useAuth } from "../src/auth";
import { useShopAvailable } from "../src/shop";
import { FONT_JP, theme } from "../src/theme";
import { Card, Chip, LoginPrompt, s, StateView, Sub } from "../src/ui";

/**
 * お知らせ設定 (Phase2 P2-3, ADR-0019). Notifications are off until the user turns them on here; the OS
 * permission is asked at that moment, not before. おやすみ時間 always exists (SPEC「就寝時間の強制通知
 * なし」): a release that comes out inside it is announced when it ends. Which casts notify is chosen per
 * cast on 推し. With the shop on, the same switch also covers "your order has shipped" (its own switch
 * below, on by default; ADR-0031 §7).
 */
const STARTS = ["20:00", "21:00", "22:00", "23:00", "00:00", "01:00"];
const ENDS = ["05:00", "06:00", "07:00", "08:00", "09:00", "10:00"];
const withValue = (list: string[], v: string) => (list.includes(v) ? list : [...list, v].sort());

export default function NotificationSettingsScreen() {
  const { signedIn, ready } = useAuth();
  const { available, settings, setSettings, error, reload } = useNotificationSettings();
  const shop = useShopAvailable();
  const [permission, setPermission] = useState<PushPermission | null>(null);
  const [registered, setRegistered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "warn"; text: string; openSettings?: boolean } | null>(null);

  const refreshDevice = useCallback(async () => {
    setPermission(await pushPermission());
    setRegistered(await deviceRegistered());
  }, []);
  useEffect(() => {
    void refreshDevice();
  }, [refreshDevice]);
  useFocusEffect(
    useCallback(() => {
      void reload();
      void refreshDevice();
    }, [reload, refreshDevice]),
  );

  if (!ready) return <StateView loading />;
  if (!signedIn) {
    return (
      <View style={[s.screen, s.pad]}>
        <Stack.Screen options={{ title: "お知らせ設定" }} />
        <LoginPrompt message="ログインすると推しの新作のお知らせを設定できます。" onLogin={() => router.push("/login")} />
      </View>
    );
  }
  if (available === false) {
    return (
      <View style={[s.screen, s.pad]}>
        <Stack.Screen options={{ title: "お知らせ設定" }} />
        <Sub>新作のお知らせは準備中です。</Sub>
      </View>
    );
  }
  if (!settings) return <StateView loading={!error} error={error ? errorMessage(error) : null} onRetry={() => void reload()} />;

  /** Saves and reports whether the server accepted it (on failure the screen shows why and reverts). */
  async function save(next: Partial<NotificationSettingsUpdate>, current: NotificationSettings): Promise<boolean> {
    const body: NotificationSettingsUpdate = {
      enabled: current.enabled,
      quietStart: current.quietStart,
      quietEnd: current.quietEnd,
      showDetails: current.showDetails,
      shopUpdates: current.shopUpdates,
      giftUpdates: current.giftUpdates,
      timeZone: deviceTimeZone(),
      ...next,
    };
    setSettings({ ...current, ...body });
    try {
      setSettings(await api.saveNotificationSettings(body));
      return true;
    } catch (e) {
      setSettings(current);
      setMessage({ tone: "warn", text: `保存できませんでした。${errorMessage(e)}` });
      return false;
    }
  }

  async function toggle(on: boolean, current: NotificationSettings) {
    setBusy(true);
    setMessage(null);
    try {
      if (on) {
        const r = await enablePushOnThisDevice();
        if (r === "denied") {
          setMessage({ tone: "warn", text: "通知が許可されていません。端末の設定でこのアプリの通知を許可してから、もう一度オンにしてください。", openSettings: Platform.OS !== "web" });
          return;
        }
        if (r === "unavailable") {
          setMessage({ tone: "warn", text: "この端末ではお知らせを受け取れません（シミュレーターや通信できない状態では利用できません）。" });
          return;
        }
        if (!(await save({ enabled: true }, current))) return;
        setMessage({ tone: "info", text: "お知らせをオンにしました。推しごとのお知らせは「推し」で選べます。" });
      } else {
        // Keep this device registered if the server still has notifications on (the save failed).
        if (!(await save({ enabled: false }, current))) return;
        await disablePushOnThisDevice();
      }
    } catch (e) {
      setMessage({ tone: "warn", text: errorMessage(e) });
    } finally {
      setBusy(false);
      await refreshDevice();
    }
  }

  const s0 = settings;
  // Sub-switches (shop, gifts) only matter while notifications reach this device.
  const on = s0.enabled && registered;
  // What else the main switch covers besides new releases (only features that are on).
  const extras = [shop ? "グッズの発送" : null, s0.gifts ? "贈ったプレゼントの受け取り" : null].filter((x): x is string => x !== null);
  const examples = [
    "「フォロー中のキャストの新作が出ました」",
    shop ? "「ご注文の商品を発送しました」" : null,
    s0.gifts ? "「贈ったプレゼントが受け取られました」" : null,
  ].filter((x): x is string => x !== null);
  return (
    <ScrollView style={s.screen} contentContainerStyle={[s.pad, { gap: theme.space(2), paddingBottom: theme.space(6) }]}>
      <Stack.Screen options={{ title: "お知らせ設定" }} />
      <Card>
        <SwitchRow
          label={extras.length > 0 ? "お知らせを受け取る" : "推しの新作のお知らせ"}
          detail={extras.length > 0 ? `推しの新作と${extras.join("・")}をお知らせします。オンにすると端末の通知の許可を求めます` : "オンにすると端末の通知の許可を求めます"}
          value={s0.enabled && registered}
          onChange={(v) => {
            if (!busy) void toggle(v, s0);
          }}
        />
        {s0.enabled && !registered ? <Banner tone="warn">この端末はまだ登録されていません。オンにし直すとこの端末にも届きます。</Banner> : null}
        {s0.enabled && registered && permission === "denied" ? (
          <Banner tone="warn">端末の設定で通知がオフになっています。届けるには端末の設定で許可してください。</Banner>
        ) : null}
        {message ? <Banner tone={message.tone}>{message.text}</Banner> : null}
        {message?.openSettings ? <Row label="端末の設定を開く" icon="settings-outline" onPress={() => void Linking.openSettings()} /> : null}
      </Card>

      <View style={{ gap: theme.space(1) }}>
        <Text style={[s.h2, { fontFamily: FONT_JP, fontSize: 18 }]} accessibilityRole="header">おやすみ時間</Text>
        <Sub>この時間はお知らせしません。この間のお知らせは、おやすみ時間が終わってから届きます。</Sub>
        <Text style={s.sub} nativeID="quiet-start">開始</Text>
        {/* One row each that scrolls sideways, instead of 5 + 1 wrapped chips (A43). */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(1) }} accessibilityLabelledBy="quiet-start">
          {withValue(STARTS, s0.quietStart).map((t) => (
            <Chip key={t} label={t} a11yLabel={`開始 ${t}`} selected={s0.quietStart === t} onPress={() => void save({ quietStart: t }, s0)} />
          ))}
        </ScrollView>
        <Text style={s.sub} nativeID="quiet-end">終了</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(1) }} accessibilityLabelledBy="quiet-end">
          {withValue(ENDS, s0.quietEnd).map((t) => (
            <Chip key={t} label={t} a11yLabel={`終了 ${t}`} selected={s0.quietEnd === t} onPress={() => void save({ quietEnd: t }, s0)} />
          ))}
        </ScrollView>
        <Sub>{`いまの設定：${s0.quietStart}〜${s0.quietEnd}（${s0.timeZone}）`}</Sub>
      </View>

      <Card>
        <SwitchRow
          label="通知に作品名を表示"
          detail={`オフのときは${examples.join("")}とだけ表示します（ロック画面にも出ます）`}
          value={s0.showDetails}
          onChange={(v) => void save({ showDetails: v }, s0)}
        />
      </Card>

      {/* While the main switch is off, the sub-switches show off (not a greyed "on") and say why above them (A44). */}
      {!on && (shop || s0.gifts) ? <Sub>お知らせをオンにすると、次の項目を選べます。</Sub> : null}

      {shop ? (
        <Card>
          <SwitchRow
            label="グッズの発送のお知らせ"
            detail="ショップのご注文を発送したときにお知らせします（おやすみ時間は避けます）"
            value={on && s0.shopUpdates}
            disabled={!on}
            onChange={(v) => void save({ shopUpdates: v }, s0)}
          />
        </Card>
      ) : null}

      {s0.gifts ? (
        <Card>
          <SwitchRow
            label="プレゼントのお知らせ"
            detail="贈ったプレゼントが受け取られたとき・相手がすでに持っていて戻ってきたときにお知らせします（おやすみ時間は避けます）"
            value={on && s0.giftUpdates}
            disabled={!on}
            onChange={(v) => void save({ giftUpdates: v }, s0)}
          />
        </Card>
      ) : null}
      <Row
        label="お知らせするキャスト"
        detail={s0.notifyingCasts > 0 ? `${s0.notifyingCasts}人` : "まだありません。「推し」で選べます"}
        icon="heart-outline"
        onPress={() => router.push("/follows")}
      />
      <Sub>新作が続いたときは1回にまとめ、お知らせは1時間に1回までです。</Sub>
    </ScrollView>
  );
}

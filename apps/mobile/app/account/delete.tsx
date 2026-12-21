import { router, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from "react-native";
import { api } from "../../src/api";
import { sendCode, signOut, useAuth, verifyCode } from "../../src/auth";
import { Banner, SwitchRow } from "../../src/components";
import { errorMessage } from "../../src/hooks";
import { previewMode } from "../../src/preview/mode";
import { FONT_JP, theme } from "../../src/theme";
import { Body, Button, Card, H1, H2, s, Sub } from "../../src/ui";

/**
 * M01 退会 (T26): explain what is deleted and what is kept, warn that store purchases are not
 * refunded, re-authenticate with a fresh email code (the API requires a recent sign-in), then
 * DELETE /v1/account and sign out locally. Wording needs operator / legal review before release.
 */
type Step = "explain" | "code" | "done";

const DELETED = ["プロフィール・メールアドレスとの紐付け", "Like したキャスト・再生位置・再生履歴", "この端末のダウンロードとオフラインライセンス"];
const KEPT = ["購入・返金の記録（会計上の法定保存のため、個人を特定できない形にして保存）"];

export default function DeleteAccount() {
  const { signedIn, email } = useAuth();
  const [step, setStep] = useState<Step>("explain");
  const [agree, setAgree] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!signedIn && step !== "done") router.back();
  }, [signedIn, step]);

  async function requestCode() {
    if (!email) return;
    setBusy(true);
    setError(null);
    const r = await sendCode(email);
    setBusy(false);
    if (!r.ok) return setError(r.reason === "rate_limited" ? "送信回数の上限に達しました。しばらく待ってから再試行してください。" : "コードを送信できませんでした。");
    setStep("code");
  }

  async function confirmDelete() {
    if (!email) return;
    setBusy(true);
    setError(null);
    try {
      const r = await verifyCode(email, code.trim());
      if (!r.ok) throw new Error("コードが正しくないか、有効期限が切れています。");
      await api.deleteAccount();
      setStep("done");
      await signOut();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (step === "done") {
    return (
      <ScrollView style={s.screen} contentContainerStyle={s.pad}>
        <Stack.Screen options={{ title: "退会" }} />
        <H1>退会しました</H1>
        <Body>ご利用ありがとうございました。この端末からもログアウトしました。</Body>
        <Sub>ストアの購入履歴（App Store / Google Play）はストア側に残ります。</Sub>
        <Button label="ホームへ" onPress={() => router.replace("/")} />
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <Stack.Screen options={{ title: "退会" }} />
      <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
        <Banner tone="warn">退会すると、購入した作品は再生できなくなります。同じメールアドレスで再登録しても購入は引き継がれません。</Banner>
        <Card>
          <H2>削除されるもの</H2>
          {DELETED.map((t) => <Bullet key={t} text={t} />)}
        </Card>
        <Card>
          <H2>保存されるもの</H2>
          {KEPT.map((t) => <Bullet key={t} text={t} />)}
        </Card>
        <Sub>退会しても、ストアでの購入代金は返金されません。返金はApp Store / Google Playの手続きによります。自動更新の購読はありません。</Sub>

        {step === "explain" ? (
          <>
            <SwitchRow label="上記の内容を確認しました" value={agree} onChange={setAgree} />
            <Button label="本人確認コードを送信" disabled={!agree} busy={busy} onPress={() => void requestCode()} accessibilityHint={`${email ?? ""}に確認コードを送ります`} />
          </>
        ) : (
          <>
            <Body>{`本人確認のため、${email ?? ""} に届いたコードを入力してください。`}</Body>
            {previewMode ? <Sub>プレビュー：コード 123456</Sub> : null}
            <TextInput
              value={code}
              onChangeText={(t) => setCode(t.replace(/\D/g, ""))}
              placeholder="6桁の数字"
              placeholderTextColor={theme.sub}
              accessibilityLabel="確認コード"
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              maxLength={10}
              style={s.input}
            />
            <Button label="退会する" danger disabled={code.length < 6} busy={busy} onPress={() => void confirmDelete()} />
          </>
        )}
        {error ? <Text style={{ color: theme.error, fontFamily: FONT_JP, fontSize: theme.font.body }} accessibilityLiveRegion="assertive">{error}</Text> : null}
        <View style={{ height: theme.space(2) }} />
        <Button label="やめる" kind="secondary" onPress={() => router.back()} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** List item whose second line starts under the text, not under the 「・」 (A47). */
function Bullet({ text }: { text: string }) {
  return (
    <View style={{ flexDirection: "row" }}>
      <Text style={s.body} accessibilityElementsHidden importantForAccessibility="no">・</Text>
      <Body style={{ flex: 1 }}>{text}</Body>
    </View>
  );
}

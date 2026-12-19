import { router, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { authConfigured, sendCode, verifyCode } from "../src/auth";
import { Banner } from "../src/components";
import { previewMode } from "../src/preview/mode";
import { FONT_JP, theme } from "../src/theme";
import { Body, Button, goBack, H1, ja, s, Sub, TextButton } from "../src/ui";

/**
 * A01 ログイン: email OTP (Supabase Auth). Apple / Google sign-in can be added later without
 * changing the API (the server only sees the Supabase JWT). Opened as a modal; closing it returns
 * to the screen that asked for login.
 */
const RESEND_SECONDS = 60; // Supabase's default per-address limit for OTP emails
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function Login() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function send() {
    const addr = email.trim();
    if (!EMAIL.test(addr)) return setError("メールアドレスの形式を確認してください。");
    setBusy(true);
    setError(null);
    const r = await sendCode(addr);
    setBusy(false);
    if (!r.ok) {
      setError(r.reason === "rate_limited" ? "送信回数の上限に達しました。しばらく待ってから再送してください。" : "コードを送信できませんでした。時間をおいて再試行してください。");
      return;
    }
    setStep("code");
    setWait(RESEND_SECONDS);
  }

  async function verify() {
    const token = code.trim();
    if (!/^\d{6,10}$/.test(token)) return setError("メールに届いた数字のコードを入力してください。");
    setBusy(true);
    setError(null);
    const r = await verifyCode(email.trim(), token);
    setBusy(false);
    if (!r.ok) {
      setError("コードが正しくないか、有効期限が切れています。再送してお試しください。");
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }

  if (!authConfigured) {
    return (
      <ScrollView style={s.screen} contentContainerStyle={s.pad}>
        <CloseInHeader />
        <H1>ログイン</H1>
        <Body>認証サーバーが設定されていません（EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY）。docs/local-dev.md を参照してください。</Body>
      </ScrollView>
    );
  }

  // The error sits right under the field it is about (A36), pulled up to it from the screen's 16px gap.
  const errorText = error ? (
    <Text style={{ color: theme.error, fontFamily: FONT_JP, fontSize: theme.font.body, lineHeight: 22, marginTop: -theme.space(1) }} accessibilityLiveRegion="assertive">{ja(error)}</Text>
  ) : null;

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
        <CloseInHeader />
        {previewMode ? <Banner>プレビューモード：任意のメールアドレスで、コード 123456 を入力するとログインできます（メールは送信されません）。</Banner> : null}
        {step === "email" ? (
          <>
            <Body>メールアドレスに確認コードを送ります。初めての方はそのまま登録になります。</Body>
            <TextInput
              value={email}
              onChangeText={setEmail}
              placeholder="mail@example.com"
              placeholderTextColor={theme.sub}
              accessibilityLabel="メールアドレス"
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              textContentType="emailAddress"
              returnKeyType="send"
              onSubmitEditing={() => void send()}
              style={[s.input, error ? { borderColor: theme.error } : null]}
            />
            {errorText}
            <Button label="コードを送信" onPress={() => void send()} busy={busy} />
          </>
        ) : (
          <>
            <Body>{`${email.trim()} に届いたコードを入力してください。`}</Body>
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
              returnKeyType="done"
              onSubmitEditing={() => void verify()}
              style={[s.input, error ? { borderColor: theme.error } : null]}
            />
            {errorText}
            <Button label="ログイン" onPress={() => void verify()} busy={busy} />
            {/* Small actions as text buttons; the waiting resend stays readable (A38). */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: theme.space(3) }}>
              <TextButton
                label={wait > 0 ? `再送（${wait}秒後）` : "コードを再送"}
                disabled={wait > 0 || busy}
                onPress={() => void send()}
              />
              <TextButton label="メールアドレスを変更" onPress={() => { setStep("email"); setCode(""); setError(null); }} />
            </View>
          </>
        )}
        <Sub>ログインすると利用規約とプライバシーポリシーに同意したものとみなします。</Sub>
        <View style={{ flexDirection: "row", gap: theme.space(2) }}>
          <Pressable accessibilityRole="link" onPress={() => router.push("/legal/terms")} style={{ minHeight: 44, justifyContent: "center" }}><Text style={[s.sub, { color: theme.text, textDecorationLine: "underline" }]}>利用規約</Text></Pressable>
          <Pressable accessibilityRole="link" onPress={() => router.push("/legal/privacy")} style={{ minHeight: 44, justifyContent: "center" }}><Text style={[s.sub, { color: theme.text, textDecorationLine: "underline" }]}>プライバシーポリシー</Text></Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** 「閉じる」 at the top left of the login sheet (A37): not everyone knows a modal closes by swiping down. */
function CloseInHeader() {
  return (
    <Stack.Screen
      options={{
        headerLeft: () => (
          <Pressable accessibilityRole="button" accessibilityLabel="閉じる" onPress={goBack} hitSlop={8} style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", paddingRight: theme.space(1), paddingLeft: Platform.OS === "web" ? theme.space(2) : 0, opacity: pressed ? 0.6 : 1 })}>
            <Text style={{ fontFamily: FONT_JP, fontSize: theme.font.body, color: theme.text }}>閉じる</Text>
          </Pressable>
        ),
      }}
    />
  );
}

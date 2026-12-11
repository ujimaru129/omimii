import { router } from "expo-router";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput } from "react-native";
import { auth, authConfigured } from "../src/auth";
import { theme } from "../src/theme";
import { Body, Button, H1, s, Sub } from "../src/ui";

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
    const { error: e } = await auth.signInWithOtp({ email: addr, options: { shouldCreateUser: true } });
    setBusy(false);
    if (e) {
      setError(e.status === 429 ? "送信回数の上限に達しました。しばらく待ってから再送してください。" : "コードを送信できませんでした。時間をおいて再試行してください。");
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
    const { error: e } = await auth.verifyOtp({ email: email.trim(), token, type: "email" });
    setBusy(false);
    if (e) {
      setError("コードが正しくないか、有効期限が切れています。再送してお試しください。");
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }

  if (!authConfigured) {
    return (
      <ScrollView style={s.screen} contentContainerStyle={s.pad}>
        <H1>ログイン</H1>
        <Body>認証サーバーが設定されていません（EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY）。docs/local-dev.md を参照してください。</Body>
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
        <H1>ログイン</H1>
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
              style={s.input}
            />
            <Button label="コードを送信" onPress={() => void send()} busy={busy} />
          </>
        ) : (
          <>
            <Body>{`${email.trim()} に届いたコードを入力してください。`}</Body>
            <TextInput
              value={code}
              onChangeText={(t) => setCode(t.replace(/\D/g, ""))}
              placeholder="123456"
              placeholderTextColor={theme.sub}
              accessibilityLabel="確認コード"
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              maxLength={10}
              returnKeyType="done"
              onSubmitEditing={() => void verify()}
              style={s.input}
            />
            <Button label="ログイン" onPress={() => void verify()} busy={busy} />
            <Button
              label={wait > 0 ? `再送（${wait}秒後）` : "コードを再送"}
              kind="secondary"
              disabled={wait > 0 || busy}
              onPress={() => void send()}
            />
            <Button label="メールアドレスを変更" kind="secondary" onPress={() => { setStep("email"); setCode(""); setError(null); }} />
          </>
        )}
        {error ? <Text style={{ color: theme.error, fontSize: theme.font.body }} accessibilityLiveRegion="assertive">{error}</Text> : null}
        <Sub>ログインすると利用規約とプライバシーポリシーに同意したものとみなします（各文書は準備中）。</Sub>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

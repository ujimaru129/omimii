import Constants from "expo-constants";
import { router } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { signOut, useAuth } from "../../src/auth";
import { theme } from "../../src/theme";
import { Body, Button, Card, H2, s, Sub } from "../../src/ui";

/**
 * M01 マイページ. Items that depend on later sprints are listed but disabled and labelled, so
 * nothing pretends to work: 購入の復元/同期 (sprint 4, store SDK), 退会 (sprint 5 UI; the API exists),
 * 規約・特商法・プライバシー (operator drafts, docs/operator-setup.md 1).
 */
export default function Me() {
  const { signedIn, email, ready } = useAuth();
  const [busy, setBusy] = useState(false);
  const version = Constants.expoConfig?.version ?? "";

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.pad}>
      <Card>
        <H2>アカウント</H2>
        {!ready ? <Sub>確認中…</Sub> : signedIn ? <Body>{email ?? "ログイン中"}</Body> : <Sub>ログインしていません</Sub>}
        {signedIn ? (
          <Button
            label="ログアウト"
            kind="secondary"
            busy={busy}
            accessibilityHint="この端末から購入作品とダウンロードの表示を消します"
            onPress={async () => {
              setBusy(true);
              try {
                await signOut();
              } finally {
                setBusy(false);
              }
            }}
          />
        ) : (
          <Button label="ログイン" onPress={() => router.push("/login")} />
        )}
      </Card>

      <Card>
        <H2>購入</H2>
        <Button label="購入の復元・同期（準備中）" kind="secondary" disabled onPress={() => undefined} />
        <Sub>ストア決済との連携後に使えるようになります。</Sub>
      </Card>

      <Card>
        <H2>サポート・規約</H2>
        {["お問い合わせ", "利用規約", "プライバシーポリシー", "特定商取引法に基づく表記"].map((label) => (
          <View key={label} style={{ minHeight: theme.minTap, justifyContent: "center" }} accessible accessibilityLabel={`${label}、準備中`}>
            <Text style={[s.body, { color: theme.sub }]}>{`${label}（準備中）`}</Text>
          </View>
        ))}
      </Card>

      {signedIn ? (
        <Card>
          <H2>退会</H2>
          <Sub>退会の手続きは準備中です。購入履歴の扱いと法定保存の説明を確認してから利用できるようにします。</Sub>
        </Card>
      ) : null}

      {__DEV__ ? <Button label="Phase0 PoC 画面（開発用）" kind="secondary" onPress={() => router.push("/poc")} /> : null}
      <Sub>{`バージョン ${version}`}</Sub>
    </ScrollView>
  );
}

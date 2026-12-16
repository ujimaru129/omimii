import {
  LEGAL_DRAFT_NOTE, LEGAL_PENDING_NOTE, LEGAL_TITLES, legalIsFinal, legalOperatorFromEnv, renderTerms, renderTokushoho,
  splitLegalText, type LegalDocId,
} from "@mimii/domain";
import Constants from "expo-constants";
import { Stack, useLocalSearchParams } from "expo-router";
import { ScrollView, Text, View } from "react-native";
import { Banner } from "../../src/components";
import { theme } from "../../src/theme";
import { Body, Card, H2, s, StateView, Sub } from "../../src/ui";

/**
 * 規約・プライバシー・特商法・お問い合わせ.
 * - 利用規約・特商法：the app variant of the full text (packages/domain/src/legal.ts, ADR-0025): store
 *   purchases only, nothing about buying or saving files on the Web. Business facts come from the
 *   build's LEGAL_* settings (app.config.ts); unfilled parts stay marked 運営者確認待ち, and the page
 *   says it is a draft until the operator approves the reviewed text.
 * - プライバシー・お問い合わせ：outlines until the operator writes them (docs/operator-setup.md 1).
 */
type Outline = { h: string; items: string[] }[];
const OUTLINES: Record<"privacy" | "contact", Outline> = {
  privacy: [
    { h: "取得する情報", items: ["メールアドレス（ログイン用）", "購入・返金の記録", "再生位置・推しキャスト", "端末識別子（オフライン再生のライセンス用）", "お知らせ用の端末トークン（お知らせをオンにした場合のみ）"] },
    { h: "主な項目", items: ["利用目的", "第三者提供と委託先（認証・決済・配信・お知らせの送信）", "保存期間と退会時の扱い", "開示・訂正・削除の請求窓口"] },
  ],
  contact: [{ h: "お問い合わせの前に", items: ["購入が反映されない：マイページの「購入の復元」をお試しください", "返金：購入したストア（App Store / Google Play）で手続きします", "お問い合わせの際は、マイページに表示される「サポートID」をお知らせください"] }],
};

const extra = (Constants.expoConfig?.extra ?? {}) as { brandName?: string; legal?: Record<string, string> };
const op = legalOperatorFromEnv(extra.legal ?? {});
const brand = String(extra.brandName ?? "");
const isDoc = (id: string): id is LegalDocId => Object.hasOwn(LEGAL_TITLES, id);

/** Text with 運営者確認待ち markers highlighted (nested Text keeps one paragraph for screen readers). */
function Marked({ text }: { text: string }) {
  return (
    <Body style={{ flex: 1 }}>
      {splitLegalText(text).map((p, i) =>
        p.tbd ? <Text key={i} style={{ color: theme.error, backgroundColor: theme.warnBg }}>{p.text}</Text> : p.text,
      )}
    </Body>
  );
}

function Row({ mark, text }: { mark: string; text: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 6 }}>
      <Text style={[s.body, { minWidth: 22 }]}>{mark}</Text>
      <Marked text={text} />
    </View>
  );
}

export default function Legal() {
  const { doc } = useLocalSearchParams<{ doc: string }>();
  const id = String(doc);
  if (!isDoc(id)) return <View style={s.screen}><StateView empty="ページが見つかりません。" /></View>;
  const title = LEGAL_TITLES[id];

  if (id === "terms") {
    const t = renderTerms("app", brand, op);
    return (
      <ScrollView style={s.screen} contentContainerStyle={s.pad}>
        <Stack.Screen options={{ title }} />
        {legalIsFinal(t, op) ? null : <Banner tone="warn">{LEGAL_DRAFT_NOTE}</Banner>}
        {brand ? <Sub>{t.title}</Sub> : null}
        {t.articles.map((a) => (
          <Card key={a.no}>
            <H2>{`第${a.no}条（${a.heading}）`}</H2>
            {a.paras.map((p, j) => (
              <View key={j} style={{ gap: 4 }}>
                {p.no === null ? <Marked text={p.text} /> : <Row mark={`${p.no}.`} text={p.text} />}
                {p.items.map((it, k) => <View key={k} style={{ paddingLeft: p.no === null ? 0 : 22 }}><Row mark={`(${k + 1})`} text={it} /></View>)}
              </View>
            ))}
          </Card>
        ))}
        <Marked text={t.supplement} />
      </ScrollView>
    );
  }

  if (id === "tokushoho") {
    const k = renderTokushoho("app", op);
    return (
      <ScrollView style={s.screen} contentContainerStyle={s.pad}>
        <Stack.Screen options={{ title }} />
        {legalIsFinal(k, op) ? null : <Banner tone="warn">{LEGAL_DRAFT_NOTE}</Banner>}
        <Card>
          {k.rows.map((r) => (
            <View key={r.label} style={{ gap: 2, paddingVertical: 6, borderTopWidth: r === k.rows[0] ? 0 : 1, borderTopColor: theme.border }}>
              <Text style={[s.sub, { fontWeight: "500" }]}>{r.label}</Text>
              <Marked text={r.value} />
            </View>
          ))}
        </Card>
      </ScrollView>
    );
  }

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.pad}>
      <Stack.Screen options={{ title }} />
      <Banner tone="warn">{LEGAL_PENDING_NOTE}</Banner>
      {brand ? <Sub>{`${brand} ${title}`}</Sub> : null}
      {id === "contact" ? (
        <Card>
          <H2>窓口</H2>
          <Marked text={op.email ? `メール：${op.email}` : "【運営者確認待ち：問い合わせ用メールアドレス】"} />
        </Card>
      ) : null}
      {OUTLINES[id].map((sec) => (
        <Card key={sec.h}>
          <H2>{sec.h}</H2>
          {sec.items.map((i) => <Row key={i} mark="・" text={i} />)}
        </Card>
      ))}
    </ScrollView>
  );
}

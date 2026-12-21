import {
  LEGAL_DRAFT_NOTE, LEGAL_PENDING_NOTE, LEGAL_TITLES, legalIsFinal, legalOperatorFromEnv, renderPrivacy, renderTerms, renderTokushoho,
  splitLegalText, type LegalDocId,
} from "@mimii/domain";
import Constants from "expo-constants";
import { Stack, useLocalSearchParams } from "expo-router";
import { ScrollView, Text, View } from "react-native";
import { Banner } from "../../src/components";
import { useShopAvailable } from "../../src/shop";
import { theme } from "../../src/theme";
import { Body, Card, H2, ja, s, StateView, Sub } from "../../src/ui";

/**
 * 規約・プライバシー・特商法・お問い合わせ.
 * - 利用規約・特商法：the app variant of the full text (packages/domain/src/legal.ts, ADR-0025): store
 *   purchases only, nothing about buying or saving files on the Web. Business facts come from the
 *   build's LEGAL_* settings (app.config.ts); unfilled parts stay marked 運営者確認待ち, and the page
 *   says it is a draft until the operator approves the reviewed text.
 * - プライバシーポリシー：the app variant of the full text (no Web purchases, no cookies), same rules.
 * - お問い合わせ：the operator's contact details and an outline.
 */
type Outline = { h: string; items: string[] }[];
const CONTACT: Outline = [{ h: "お問い合わせの前に", items: ["購入が反映されない：「Me」タブの「購入の復元」をお試しください", "返金：購入したストア（App Store / Google Play）で手続きします", "お問い合わせの際は、「Me」タブに表示される「サポートID」をお知らせください"] }];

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
  // Shop clauses (ADR-0031) only while the server has the shop on.
  const features = { shop: useShopAvailable() };
  const id = String(doc);
  if (!isDoc(id)) return <View style={s.screen}><StateView empty="ページが見つかりません。" /></View>;
  const title = LEGAL_TITLES[id];

  if (id === "terms" || id === "privacy") {
    const t = id === "terms" ? renderTerms("app", brand, op, features) : renderPrivacy("app", brand, op, features);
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
    const k = renderTokushoho("app", op, features);
    return (
      <ScrollView style={s.screen} contentContainerStyle={s.pad}>
        <Stack.Screen options={{ title }} />
        {legalIsFinal(k, op) ? null : <Banner tone="warn">{LEGAL_DRAFT_NOTE}</Banner>}
        <Card>
          {k.rows.map((r) => (
            <View key={r.label} style={{ gap: 2, paddingVertical: 6, borderTopWidth: r === k.rows[0] ? 0 : 1, borderTopColor: "rgba(255,255,255,0.08)" }}>
              <Text style={s.sub}>{r.label}</Text>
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
      <Card>
        <H2>窓口</H2>
        {/* A70: the address on its own line, a little smaller; the pending marker breaks only between phrases. */}
        <Text style={s.sub}>メール</Text>
        {op.email ? (
          <Text selectable style={[s.body, { fontSize: 14 }]}>{op.email}</Text>
        ) : (
          <Text style={[s.body, { color: theme.error, backgroundColor: theme.warnBg, alignSelf: "flex-start", maxWidth: "100%" }]}>{ja("【運営者確認待ち：問い合わせ用メールアドレス】")}</Text>
        )}
      </Card>
      {CONTACT.map((sec) => (
        <Card key={sec.h}>
          <H2>{sec.h}</H2>
          {sec.items.map((i) => <Row key={i} mark="・" text={i} />)}
        </Card>
      ))}
    </ScrollView>
  );
}

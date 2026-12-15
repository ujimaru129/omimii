import Constants from "expo-constants";
import { Stack, useLocalSearchParams } from "expo-router";
import { ScrollView, Text, View } from "react-native";
import { Banner } from "../../src/components";
import { Body, Card, H2, s, StateView, Sub } from "../../src/ui";

/**
 * 規約・プライバシー・特商法・お問い合わせ. The final texts are written and approved by the
 * operator (docs/operator-setup.md 1); until then each page shows its outline and marks every
 * unfilled item as 運営者確認待ち instead of inventing legal content or business details.
 * Once the web pages exist (`path`), release builds should show those instead.
 */
type Doc = { title: string; path: string; sections: { h: string; items: string[] }[] };
const TBD = "（運営者確認待ち）";

const DOCS: Record<string, Doc> = {
  terms: {
    title: "利用規約",
    path: "/terms",
    sections: [
      { h: "主な項目", items: ["サービスの内容と利用条件", "アカウントと本人確認", "デジタルコンテンツの購入・利用範囲（個人での視聴に限る）", "禁止事項（録音・複製・再配布・AI学習への利用など）", "返金（App Store / Google Play の規定による。返金を受けた作品は再生・閲覧できなくなる）", "サービスの変更・終了、免責、準拠法"] },
    ],
  },
  privacy: {
    title: "プライバシーポリシー",
    path: "/privacy",
    sections: [
      { h: "取得する情報", items: ["メールアドレス（ログイン用）", "購入・返金の記録", "再生位置・推しキャスト", "端末識別子（オフライン再生のライセンス用）", "お知らせ用の端末トークン（お知らせをオンにした場合のみ）"] },
      { h: "主な項目", items: ["利用目的", "第三者提供と委託先（認証・決済・配信・お知らせの送信）", "保存期間と退会時の扱い", "開示・訂正・削除の請求窓口"] },
    ],
  },
  tokushoho: {
    title: "特定商取引法に基づく表記",
    path: "/tokushoho",
    sections: [
      { h: "表記項目", items: ["販売事業者", "運営責任者", "所在地", "連絡先", "販売価格（各作品ページに税込で表示）", "支払方法（App Store / Google Play）", "提供時期（決済確認後すぐ）", "返品・キャンセル（デジタルコンテンツの性質上、原則不可。ストアの返金規定による）"] },
    ],
  },
  contact: {
    title: "お問い合わせ",
    path: "/contact",
    sections: [{ h: "お問い合わせの前に", items: ["購入が反映されない：マイページの「購入の復元」をお試しください", "返金：購入したストア（App Store / Google Play）で手続きします", "お問い合わせの際は、マイページに表示される「サポートID」をお知らせください"] }],
  },
};

export default function Legal() {
  const { doc } = useLocalSearchParams<{ doc: string }>();
  const d = DOCS[String(doc)];
  const brand = String(Constants.expoConfig?.extra?.brandName ?? "");
  if (!d) return <View style={s.screen}><StateView empty="ページが見つかりません。" /></View>;

  return (
    <ScrollView style={s.screen} contentContainerStyle={s.pad}>
      <Stack.Screen options={{ title: d.title }} />
      <Banner tone="warn">{`本文は運営者が作成・確認中です。以下は掲載予定の項目です${TBD}。`}</Banner>
      {brand ? <Sub>{`${brand} ${d.title}`}</Sub> : null}
      {d.sections.map((sec) => (
        <Card key={sec.h}>
          <H2>{sec.h}</H2>
          {sec.items.map((i) => (
            <View key={i} style={{ flexDirection: "row", gap: 6 }}>
              <Text style={s.body}>・</Text>
              <Body style={{ flex: 1 }}>{i}</Body>
            </View>
          ))}
        </Card>
      ))}
    </ScrollView>
  );
}

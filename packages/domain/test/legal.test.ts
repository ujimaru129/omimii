import { describe, expect, it } from "vitest";
import {
  LEGAL_TBD_PATTERN, legalIsFinal, legalOperatorFromEnv, OFFLINE_DEVICE_LIMIT, OFFLINE_LICENSE_DAYS,
  REFUND_WINDOW_DAYS, renderPrivacy, renderTerms, renderTokushoho, SHOP_ADDRESS_KEEP_DAYS, SHOP_DEFECT_DAYS, SHOP_MINOR_MONTHLY_LIMITS, shopReturnSummary, splitLegalText,
  type LegalOperator,
} from "../src";

const EMPTY: LegalOperator = { approved: false };
const FULL: LegalOperator = legalOperatorFromEnv({
  LEGAL_SELLER: "株式会社テスト", LEGAL_MANAGER: "試験 太郎", LEGAL_REPRESENTATIVE: "代表 花子", LEGAL_ADDRESS: "東京都千代田区テスト 1-1",
  LEGAL_PHONE: "03-0000-0000", LEGAL_PHONE_HOURS: "平日 10:00〜18:00", LEGAL_EMAIL: "support@example.test",
  LEGAL_CONTACT_URL: "https://example.test/contact", LEGAL_COURT: "東京地方裁判所",
  LEGAL_EFFECTIVE_DATE: "2027年1月10日", LEGAL_APPROVED: "true",
});
const texts = (t: ReturnType<typeof renderTerms>) =>
  [t.supplement, ...t.articles.flatMap((a) => [a.heading, ...a.paras.flatMap((p) => [p.text, ...p.items])])];

describe("legal texts (ADR-0025)", () => {
  it("web terms: 19 articles, numbered paragraphs, cross references follow the numbering", () => {
    const t = renderTerms("web", "テスト", EMPTY);
    expect(t.articles).toHaveLength(19);
    expect(t.articles.map((a) => a.no)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
    const files = t.articles.find((a) => a.heading === "ファイルの保存")!;
    const refund = t.articles.find((a) => a.heading === "返品・返金")!;
    expect(files.no).toBe(8);
    expect(refund.no).toBe(11);
    expect(files.paras[3]!.text).toContain("返金（第11条第3項）の対象外");
    expect(refund.paras[2]!.items).toHaveLength(3);
    expect(refund.paras[2]!.items[0]).toContain(`${REFUND_WINDOW_DAYS} 日以内`);
    expect(refund.paras[2]!.items[2]).toContain("10% 未満");
    expect(refund.paras[3]!.text).toContain("第11条第3項の返金をお断り");
    expect(refund.paras[1]!.text).toContain("第11条第5項によります");
    expect(t.articles.find((a) => a.heading === "利用の停止")!.paras[0]).toMatchObject({ no: null });
    expect(t.articles.find((a) => a.heading === "利用の停止")!.paras[0]!.text).toContain("第12条に違反");
    expect(t.articles.find((a) => a.heading === "作品の利用の範囲")!.paras[2]!.text).toContain("ファイルの保存（第8条）");
    expect(t.articles.find((a) => a.heading === "アプリでのオフライン再生・表示")!.paras.map((p) => p.text).join()).toContain(
      `${OFFLINE_DEVICE_LIMIT} 台まで`,
    );
    // ADR-0027: bonuses' voice and video share the device limit and are deleted on refund / sign-out.
    const offline = t.articles.find((a) => a.heading === "アプリでのオフライン再生・表示")!.paras.map((p) => p.text).join();
    expect(offline).toContain("音声作品・写真集・購入特典を合わせて");
    expect(offline).toContain("保存した写真集と購入特典は使えなくなり、削除されます");
    // ADR-0028: offline files are kept out of device backups, so a new device downloads them again.
    expect(offline).toContain("端末のバックアップに含めません");
  });

  it("app terms: nothing about buying or saving files on the Web, and renumbered without gaps", () => {
    const t = renderTerms("app", "テスト", EMPTY);
    expect(t.articles).toHaveLength(18);
    expect(t.articles.map((a) => a.no)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    const all = texts(t).join("\n");
    for (const banned of ["Web 購入", "Web で", "ファイルの保存", "クレジットカード", "Stripe", "誤って購入", "決済画面"]) {
      expect(all, banned).not.toContain(banned);
    }
    const refund = t.articles.find((a) => a.heading === "返品・返金")!;
    expect(refund.no).toBe(10);
    expect(refund.paras.map((p) => p.no)).toEqual([1, 2, 3, 4]);
    expect(refund.paras[2]!.text).toContain("App Store または Google Play の規定");
    expect(t.articles.find((a) => a.heading === "利用の停止")!.paras[0]!.text).toContain("第11条に違反");
  });

  it("app tokushoho pays through the stores only", () => {
    const all = renderTokushoho("app", FULL).rows.map((r) => `${r.label}:${r.value}`).join("\n");
    for (const banned of ["Web", "クレジットカード", "ファイルの保存"]) expect(all, banned).not.toContain(banned);
    expect(all).toContain("支払方法:App Store または Google Play の決済。");
    expect(all).toContain(`${OFFLINE_LICENSE_DAYS} 日ごと`);
  });

  it("unfilled operator facts stay visibly marked and keep the page a draft", () => {
    const t = renderTerms("web", "テスト", EMPTY);
    expect(t.articles[0]!.paras[0]!.text).toContain("【運営者確認待ち：運営者名】（以下「運営者」）");
    expect(t.supplement).toContain("【運営者確認待ち：施行日】");
    expect(t.unfilled).toEqual(expect.arrayContaining(["【運営者確認待ち：運営者名】", "【運営者確認待ち：施行日】"]));
    expect(legalIsFinal(t, { approved: true })).toBe(false);
    const k = renderTokushoho("web", EMPTY);
    expect(k.rows.find((r) => r.label === "販売事業者")!.value).toBe("【運営者確認待ち：法人名または氏名】");
    expect(k.unfilled.length).toBeGreaterThanOrEqual(5);
  });

  it("filled operator facts replace their markers; open policy choices still keep the terms a draft", () => {
    const t = renderTerms("web", "テスト", FULL);
    expect(t.articles[0]!.paras[0]!.text).toContain("株式会社テスト（以下「運営者」）が提供するテスト");
    expect(t.articles.at(-1)!.paras[0]!.text).toContain("東京地方裁判所を第一審");
    expect(t.supplement).toBe("附則：この規約は、2027年1月10日から施行します。");
    // 告知期間・作品を止めるときの補償・終了時の扱いは運営者の決定待ち (ADR-0025)
    expect(t.unfilled).toHaveLength(4);
    expect(legalIsFinal(t, FULL)).toBe(false);

    const k = renderTokushoho("web", FULL);
    expect(k.rows.find((r) => r.label === "電話番号")!.value).toBe("03-0000-0000（受付時間：平日 10:00〜18:00）");
    expect(k.rows.find((r) => r.label === "メールアドレス")!.value).toContain("support@example.test（お問い合わせフォーム：");
    expect(k.unfilled).toEqual([expect.stringContaining("アプリの対応 OS")]);
    expect(legalIsFinal(k, FULL)).toBe(false);
    expect(legalIsFinal({ unfilled: [] }, FULL)).toBe(true);
    expect(legalIsFinal({ unfilled: [] }, { ...FULL, approved: false })).toBe(false);
  });

  it("reads only non-empty settings and approval as exactly 'true'", () => {
    expect(legalOperatorFromEnv({ LEGAL_SELLER: "  ", LEGAL_APPROVED: "1" })).toEqual({ approved: false });
    expect(legalOperatorFromEnv({ LEGAL_SELLER: " 株式会社テスト " })).toEqual({ approved: false, seller: "株式会社テスト" });
  });

  it("splits text around markers for highlighting", () => {
    expect(splitLegalText("前【運営者確認待ち：A】中【運営者確認待ち：B】")).toEqual([
      { text: "前", tbd: false }, { text: "【運営者確認待ち：A】", tbd: true },
      { text: "中", tbd: false }, { text: "【運営者確認待ち：B】", tbd: true },
    ]);
    expect(splitLegalText("なし")).toEqual([{ text: "なし", tbd: false }]);
    expect("x".match(LEGAL_TBD_PATTERN)).toBeNull();
  });

  it("privacy policy: web 16 articles, app 15 (no cookies), references follow the numbering", () => {
    const w = renderPrivacy("web", "テスト", EMPTY);
    const a = renderPrivacy("app", "テスト", EMPTY);
    expect(w.title).toBe("テスト プライバシーポリシー");
    expect(w.articles).toHaveLength(16);
    expect(a.articles).toHaveLength(15);
    expect(w.articles.map((x) => x.heading)).toContain("Cookie など");
    expect(a.articles.map((x) => x.heading)).not.toContain("Cookie など");
    const provide = (t: typeof w) => t.articles.find((x) => x.heading === "第三者への提供")!.paras[0]!.items.at(-1);
    expect(provide(w)).toBe("第8条の委託をする場合");
    expect(provide(a)).toBe("第8条の委託をする場合");
    const req = (t: typeof w) => t.articles.find((x) => x.heading === "開示などの請求")!.paras[1]!.text;
    expect(req(w)).toContain("第16条の窓口");
    expect(req(a)).toContain("第15条の窓口");
    expect(w.supplement).toBe("附則：このポリシーは、【運営者確認待ち：制定日】から適用します。");
  });

  it("privacy policy, app version: nothing about Web purchases, card payments, cookies or saving files", () => {
    const all = texts(renderPrivacy("app", "テスト", EMPTY)).join("\n");
    for (const word of ["Stripe", "Web サイトでの購入", "決済代行会社", "Cookie", "ファイルを保存", "Do Not Track"]) {
      expect(all).not.toContain(word);
    }
    const web = texts(renderPrivacy("web", "テスト", EMPTY)).join("\n");
    for (const word of ["Stripe", "決済代行会社", "Cookie", "ファイルを保存したかどうか", "Global Privacy Control"]) {
      expect(web).toContain(word);
    }
  });

  it("privacy policy: order e-mails (ADR-0033) are named on both; the app's version mentions neither gifts nor the Web", () => {
    const app = texts(renderPrivacy("app", "テスト", EMPTY, { shop: true, gifts: true })).join("\n");
    expect(app).toContain("ご注文についてのお知らせをメールで送るため");
    expect(app).toContain("広告のメールは送りません");
    expect(app).not.toMatch(/プレゼント|アカウントのページ|Web サイトでの/);
    const web = texts(renderPrivacy("web", "テスト", EMPTY, { shop: true, gifts: true })).join("\n");
    expect(web).toContain("アカウントのページで止められます");
    expect(web).toContain("ログインの確認コードと、ご注文のお知らせのメールの送信");
  });

  it("privacy policy states what the app does not collect and what sign-out / account deletion remove", () => {
    const p = renderPrivacy("app", "テスト", EMPTY);
    const body = (h: string) => p.articles.find((x) => x.heading === h)!.paras.map((x) => [x.text, ...x.items].join()).join();
    expect(body("取得しない情報")).toContain("広告用の識別子（IDFA / AAID）");
    expect(body("取得する情報")).toContain("パスワードは取得しません");
    expect(body("保存期間と退会")).toContain("お知らせの設定と端末の登録");
    expect(body("保存期間と退会")).toContain("お知らせの送信の履歴は 90 日");
    expect(body("端末に保存する情報")).toContain("ログアウトすると");
    expect(body("購入コードの埋め込み")).toContain("公表することはありません");
  });

  it("privacy policy: operator facts fill the contact article; policy choices keep it a draft", () => {
    const p = renderPrivacy("web", "テスト", FULL);
    const contact = p.articles.at(-1)!.paras[0]!.items;
    expect(contact).toEqual([
      "事業者：株式会社テスト", "所在地：東京都千代田区テスト 1-1", "代表者：代表 花子",
      "窓口：support@example.test（お問い合わせフォーム：https://example.test/contact）",
    ]);
    expect(p.supplement).toBe("附則：このポリシーは、2027年1月10日から適用します。");
    // ホスティング・メール送信の事業者、外国の事業者の情報の示し方、保存期間 3 つ、手数料
    expect(p.unfilled).toHaveLength(7);
    expect(legalIsFinal(p, FULL)).toBe(false);
    expect(legalOperatorFromEnv({ LEGAL_REPRESENTATIVE: " 代表 花子 " })).toEqual({ approved: false, representative: "代表 花子" });
  });

  describe("shop clauses (ADR-0031)", () => {
  it("states the return terms for each kind of shop order", () => {
    expect(shopReturnSummary("goods", true)).toContain(`${SHOP_DEFECT_DAYS} 日以内`);
    expect(shopReturnSummary("goods", true)).not.toContain("くじ");
    expect(shopReturnSummary("lottery", true)).toContain("引き直し");
    expect(shopReturnSummary("lottery", false)).toContain("返品・返金はできません");
  });
    const SHOP = { shop: true };
    it("are absent while the shop is off, and added without breaking the numbering when it is on", () => {
      for (const v of ["web", "app"] as const) {
        const off = renderTerms(v, "テスト", EMPTY);
        const on = renderTerms(v, "テスト", EMPTY, SHOP);
        expect(texts(off).join()).not.toMatch(/くじ|グッズ/);
        expect(on.articles).toHaveLength(off.articles.length + 1);
        expect(on.articles.map((a) => a.no)).toEqual(Array.from({ length: on.articles.length }, (_, i) => i + 1));
        const shop = on.articles.find((a) => a.heading === "グッズとくじ")!;
        const all = shop.paras.map((p) => p.text).join();
        expect(all).toContain("ボックス式で、ハズレはありません");
        expect(all).toContain("残りの数に比例した確率");
        expect(all).toContain("特定の賞をそろえることを条件に別の賞品を提供することはありません");
        expect(all).toContain(`到着から ${SHOP_DEFECT_DAYS} 日以内`);
        expect(all).toContain("法定代理人の同意");
        // Cross references still follow the (shifted) numbering.
        const refund = on.articles.find((a) => a.heading === "返品・返金")!;
        if (v === "web") expect(refund.paras[3]!.text).toContain(`第${refund.no}条第3項の返金をお断り`);
      }
    });
    it("app variant: digital-prize lotteries are store purchases; never a Web purchase of digital items", () => {
      const shop = renderTerms("app", "テスト", EMPTY, SHOP).articles.find((a) => a.heading === "グッズとくじ")!;
      const all = shop.paras.map((p) => p.text).join();
      expect(all).toContain("デジタル特典が当たるくじは、App Store または Google Play で支払います");
      expect(all).not.toContain("Web サイト");
      const k = renderTokushoho("app", FULL, SHOP);
      expect(k.rows.map((r) => r.value).join()).not.toContain("Web");
    });
    it("minors (B37): the monthly caps in the terms; the birth month in the privacy policy only with the shop", () => {
      const all = renderTerms("web", "テスト", EMPTY, SHOP).articles.find((a) => a.heading === "グッズとくじ")!.paras.map((p) => p.text).join();
      for (const l of SHOP_MINOR_MONTHLY_LIMITS) expect(all).toContain(`${l.jpy.toLocaleString("ja-JP")}円`);
      const privacyText = (f: object) => JSON.stringify(renderPrivacy("web", "テスト", EMPTY, f));
      expect(privacyText(SHOP)).toContain("生まれた年と月");
      expect(privacyText({})).not.toContain("生まれた年と月");
    });
    it("last-one prize (B38) and the cart's one shipping fee (B41) are in the terms and 特商法", () => {
      const all = renderTerms("web", "テスト", EMPTY, SHOP).articles.find((a) => a.heading === "グッズとくじ")!.paras.map((p) => p.text).join();
      expect(all).toContain("ラストワン賞");
      expect(all).toContain("どなたにも差し上げません");
      const rows = renderTokushoho("web", FULL, SHOP).rows;
      expect(rows.find((r) => r.label === "くじの内容")?.value).toContain("ラストワン賞");
      expect(rows.find((r) => r.label === "グッズ・くじの販売価格と送料")?.value).toContain("最も高い送料を 1 回だけ");
    });
    it("特商法: shipping, delivery time, returns and the lottery rule; privacy: address, Stripe, carrier, erasure", () => {
      const off = renderTokushoho("web", FULL);
      const on = renderTokushoho("web", FULL, SHOP);
      expect(on.rows.length).toBe(off.rows.length + 6);
      const labels = on.rows.map((r) => r.label);
      expect(labels).toEqual(expect.arrayContaining(["グッズ・くじの販売価格と送料", "グッズの引渡時期", "グッズ・くじの返品・交換", "くじの内容"]));
      expect(on.unfilled).toEqual(off.unfilled);
      for (const v of ["web", "app"] as const) {
        const p = texts(renderPrivacy(v, "テスト", EMPTY, SHOP)).join();
        expect(p).toContain("お届け先（氏名・住所・電話番号）");
        expect(p).toContain("Stripe：グッズ・くじの決済");
        expect(p).toContain("グッズの発送（お届け先の氏名・住所・電話番号を渡します）");
        expect(p).toContain(`${SHOP_ADDRESS_KEEP_DAYS} 日後`);
        expect(texts(renderPrivacy(v, "テスト", EMPTY)).join()).not.toMatch(/グッズ|くじ/);
      }
    });
  });
  describe("gift clauses (ADR-0032)", () => {
    const GIFT = { gifts: true };
    it("web only, and only while gifts are on; numbering and references still hold", () => {
      const off = renderTerms("web", "テスト", EMPTY);
      const on = renderTerms("web", "テスト", EMPTY, GIFT);
      expect(texts(off).join()).not.toContain("プレゼント");
      expect(on.articles).toHaveLength(off.articles.length + 1);
      expect(on.articles.map((a) => a.no)).toEqual(Array.from({ length: on.articles.length }, (_, i) => i + 1));
      const gift = on.articles.find((a) => a.heading === "プレゼント")!;
      const all = gift.paras.map((p) => p.text).join();
      expect(all).toContain("クレジットカードに限ります");
      expect(all).toContain("180 日以内");
      expect(all).toContain("前のリンクは使えなくなります");
      expect(all).not.toMatch(/undefined|第NaN/);
      const refund = on.articles.find((a) => a.heading === "返品・返金")!;
      expect(all).toContain(`第${refund.no}条`);
      expect(texts(on).join()).toContain(`第${gift.no}条によります`);
      // The app never shows gifts, whatever the flag says.
      const app = renderTerms("app", "テスト", EMPTY, GIFT);
      expect(app).toEqual(renderTerms("app", "テスト", EMPTY));
      expect(renderPrivacy("app", "テスト", EMPTY, GIFT)).toEqual(renderPrivacy("app", "テスト", EMPTY));
      expect(renderTokushoho("app", FULL, GIFT)).toEqual(renderTokushoho("app", FULL));
    });
    it("特商法 rows and privacy text appear with gifts on (web)", () => {
      const off = renderTokushoho("web", FULL);
      const on = renderTokushoho("web", FULL, GIFT);
      expect(on.rows.length).toBe(off.rows.length + 3);
      expect(on.rows.map((r) => r.label)).toEqual(expect.arrayContaining(["プレゼントの支払方法", "プレゼントの引渡時期", "プレゼントの取り消し・返金"]));
      expect(on.rows.find((r) => r.label === "販売数量")?.value).toContain("プレゼントとして購入する場合を除きます");
      expect(on.unfilled).toEqual(off.unfilled);
      const p = JSON.stringify(renderPrivacy("web", "テスト", EMPTY, GIFT));
      expect(p).toContain("送り主の名前とメッセージ");
      expect(p).toContain("贈る相手の連絡先・住所は取得しません");
      expect(JSON.stringify(renderPrivacy("web", "テスト", EMPTY))).not.toContain("プレゼント");
    });
  });
  describe("download card clauses (ADR-0040)", () => {
    const CARD = { cards: true };
    it("web only, and only while cards are on; numbering and references still hold", () => {
      const off = renderTerms("web", "テスト", EMPTY);
      const on = renderTerms("web", "テスト", EMPTY, CARD);
      expect(texts(off).join()).not.toContain("ダウンロードカード");
      expect(on.articles).toHaveLength(off.articles.length + 1);
      expect(on.articles.map((a) => a.no)).toEqual(Array.from({ length: on.articles.length }, (_, i) => i + 1));
      const card = on.articles.find((a) => a.heading === "ダウンロードカード")!;
      const all = card.paras.map((p) => p.text).join();
      expect(all).toContain("1 つのアカウントで 1 回だけ");
      expect(all).toContain("カードは使われません");
      expect(all).toContain("再発行・返金をしません");
      expect(all).toContain("受け取った後でも利用の権利を取り消す");
      expect(all).not.toMatch(/undefined|第NaN/);
      for (const h of ["作品の利用の範囲", "デジタル写真集と購入特典", "返品・返金"]) {
        expect(all).toContain(`第${on.articles.find((a) => a.heading === h)!.no}条`);
      }
      expect(on.articles.find((a) => a.heading === "用語")!.paras.map((p) => p.text).join()).toContain("「ダウンロードカード」");
      expect(on.unfilled).toEqual(off.unfilled);
      // With gifts and the shop on as well, every reference still resolves.
      expect(() => renderTerms("web", "テスト", EMPTY, { shop: true, gifts: true, cards: true })).not.toThrow();
    });
    it("the app never mentions cards (App Store 3.1.1); 特商法 is unchanged (cards are sold face to face)", () => {
      expect(renderTerms("app", "テスト", EMPTY, CARD)).toEqual(renderTerms("app", "テスト", EMPTY));
      expect(renderPrivacy("app", "テスト", EMPTY, CARD)).toEqual(renderPrivacy("app", "テスト", EMPTY));
      expect(renderTokushoho("web", FULL, CARD)).toEqual(renderTokushoho("web", FULL));
      expect(renderTokushoho("app", FULL, CARD)).toEqual(renderTokushoho("app", FULL));
    });
    it("the web privacy policy names what a redemption records, and that the code itself is not kept", () => {
      const p = JSON.stringify(renderPrivacy("web", "テスト", EMPTY, CARD));
      expect(p).toContain("受け取ったカードの番号");
      expect(p).toContain("シリアルコードそのものは保存しません");
      expect(p).toContain("カードの不正な利用を防ぐため");
      expect(JSON.stringify(renderPrivacy("web", "テスト", EMPTY))).not.toContain("ダウンロードカード");
    });
  });
});

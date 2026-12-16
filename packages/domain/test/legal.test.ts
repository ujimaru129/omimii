import { describe, expect, it } from "vitest";
import {
  LEGAL_TBD_PATTERN, legalIsFinal, legalOperatorFromEnv, OFFLINE_DEVICE_LIMIT, OFFLINE_LICENSE_DAYS,
  REFUND_WINDOW_DAYS, renderTerms, renderTokushoho, splitLegalText, type LegalOperator,
} from "../src";

const EMPTY: LegalOperator = { approved: false };
const FULL: LegalOperator = legalOperatorFromEnv({
  LEGAL_SELLER: "株式会社テスト", LEGAL_MANAGER: "試験 太郎", LEGAL_ADDRESS: "東京都千代田区テスト 1-1",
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
});

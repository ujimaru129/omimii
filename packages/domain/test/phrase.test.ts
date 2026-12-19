import { describe, expect, it } from "vitest";
import { jaKeepPhrases, jaPhrases, WORD_JOINER } from "../src/phrase/phrase";

const breaksIn = (text: string) => jaPhrases(text);

describe("jaPhrases", () => {
  it("gives the text back when joined", () => {
    for (const t of ["購入した作品は、ログインしたアカウントのライブラリで聴けます。", "テストセット05（10分×5）", "", "Hello world"]) {
      expect(jaPhrases(t).join("")).toBe(t);
    }
  });

  it("keeps short brackets and numbers with their units on one line", () => {
    const p = breaksIn("テストセット05（10分×5）");
    expect(p.some((x) => x.includes("（10分×5）"))).toBe(true);
    expect(breaksIn("雨音と添い寝 120分（テスト05）").some((x) => x.includes("（テスト05）"))).toBe(true);
    for (const x of breaksIn("2時間・テストキャスト05")) expect(x).not.toMatch(/^時間/);
    // a long title can still break before the bracket
    expect(p).toEqual(["テストセット05", "（10分×5）"]);
  });

  it("does not break inside common words", () => {
    const p = breaksIn("プライバシーポリシーとログインのご案内。プレゼントが受け取られました。");
    for (const w of ["プライバシーポリシー", "ログイン", "プレゼント", "受け取られました"]) {
      expect(p.some((x) => x.includes(w))).toBe(true);
    }
  });

  it("leaves text without Japanese alone", () => {
    expect(jaPhrases("SET · 5 TRACKS")).toEqual(["SET · 5 TRACKS"]);
  });
});

describe("jaKeepPhrases", () => {
  it("joins characters inside a phrase only", () => {
    const s = jaKeepPhrases("見るたび、聴くたび、好きになる。");
    expect(s.replaceAll(WORD_JOINER, "")).toBe("見るたび、聴くたび、好きになる。");
    const pieces = s.split(/(?<!\u2060)(?!\u2060)/u);
    expect(pieces.length).toBeGreaterThan(1);
  });

  it("never splits a surrogate pair or an emoji sequence", () => {
    const s = jaKeepPhrases("ありがとう🎄👍🏽");
    expect(s).toContain("👍🏽");
    expect(s.replaceAll(WORD_JOINER, "")).toBe("ありがとう🎄👍🏽");
  });
});

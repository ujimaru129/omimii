import { describe, expect, it } from "vitest";
import {
  CARD_CODE_LENGTH, cardCodeHash, cardNumber, cardRedeemPageUrl, cardRedeemUrl, deriveCardCode, formatCardCode, normalizeCardCode, parseCardNumber,
} from "../src/cards";

const SECRET = new Uint8Array(32).fill(7);
const OTHER = new Uint8Array(32).fill(8);
const BATCH = "11111111-2222-4333-8444-555555555555";

describe("download card codes (ADR-0040)", () => {
  it("derives 16 Crockford characters, the same each time, different per serial, batch and secret", async () => {
    const a = await deriveCardCode(SECRET, BATCH, 1);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(await deriveCardCode(SECRET, BATCH, 1)).toBe(a);
    expect(await deriveCardCode(SECRET, BATCH.toUpperCase(), 1)).toBe(a);
    const many = new Set(await Promise.all(Array.from({ length: 500 }, (_, i) => deriveCardCode(SECRET, BATCH, i + 1))));
    expect(many.size).toBe(500);
    expect(await deriveCardCode(SECRET, "11111111-2222-4333-8444-555555555556", 1)).not.toBe(a);
    expect(await deriveCardCode(OTHER, BATCH, 1)).not.toBe(a);
  });

  it("refuses a short secret and a bad serial", async () => {
    await expect(deriveCardCode(new Uint8Array(16), BATCH, 1)).rejects.toThrow(/secret/);
    await expect(deriveCardCode(SECRET, BATCH, 0)).rejects.toThrow(/serial/);
  });

  it("reads codes as people type them: lower case, hyphens, spaces, full-width, O/I/L for 0/1", () => {
    const code = "AB12CD34EF56GH78";
    expect(normalizeCardCode("ab12-cd34-ef56-gh78")).toBe(code);
    expect(normalizeCardCode(" AB12 CD34 EF56 GH78 ")).toBe(code);
    expect(normalizeCardCode("ＡＢ１２－ＣＤ３４－ＥＦ５６－ＧＨ７８")).toBe(code);
    expect(normalizeCardCode("OOOO-IIII-LLLL-0000")).toBe("0000111111110000");
    expect(normalizeCardCode("AB12CD34EF56GH7")).toBeNull();
    expect(normalizeCardCode("AB12CD34EF56GH78X")).toBeNull();
    expect(normalizeCardCode("AB12CD34EF56GH7U")).toBeNull(); // U is not in the alphabet
    expect(normalizeCardCode("")).toBeNull();
  });

  it("formats, hashes and links without putting the code in the path or query", async () => {
    const code = await deriveCardCode(SECRET, BATCH, 42);
    expect(formatCardCode(code)).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(normalizeCardCode(formatCardCode(code))).toBe(code);
    expect(code).toHaveLength(CARD_CODE_LENGTH);
    const h = await cardCodeHash(code);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await cardCodeHash(code)).toBe(h);
    const url = cardRedeemUrl("https://web.test/", code);
    expect(url).toBe(`https://web.test/redeem#${formatCardCode(code)}`);
    expect(new URL(url).search).toBe("");
    // The shared QR code and the printed address: the same page on every card.
    expect(cardRedeemPageUrl("https://web.test//")).toBe("https://web.test/redeem");
  });

  it("card numbers are printed as REF-0042 and read back from what support types", () => {
    expect(cardNumber("K7Q2M9", 42)).toBe("K7Q2M9-0042");
    expect(parseCardNumber("K7Q2M9-0042")).toEqual({ ref: "K7Q2M9", serial: 42 });
    expect(parseCardNumber("k7q2m9 42")).toEqual({ ref: "K7Q2M9", serial: 42 });
    expect(parseCardNumber("K7Q2MO-1")).toEqual({ ref: "K7Q2M0", serial: 1 });
    expect(parseCardNumber("K7Q2M9-0000")).toBeNull();
    expect(parseCardNumber("K7Q2M-0042")).toBeNull();
    expect(parseCardNumber("K7Q2MU-0042")).toBeNull();
  });
});

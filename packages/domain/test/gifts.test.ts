import { describe, expect, it } from "vitest";
import {
  base64UrlDecode,
  base64UrlEncode,
  GiftCreateRequest,
  giftLinkUrl,
  giftShareText,
  giftTokenFromHash,
  lineShareUrl,
  signGiftToken,
  verifyGiftToken,
} from "../src";

const SECRET = new Uint8Array(32).fill(7);
const ORDER = "0b9e0a52-6f0c-4c1e-9d55-5a3c1d2e7f10";

describe("gift links (ADR-0032)", () => {
  it("a token names its order and link version and verifies only with the same secret", async () => {
    const t = await signGiftToken(SECRET, ORDER, 3);
    expect(t).toMatch(/^[A-Za-z0-9_-]{48}$/);
    expect(await verifyGiftToken(SECRET, t)).toEqual({ orderId: ORDER, version: 3 });
    expect(await verifyGiftToken(new Uint8Array(32).fill(8), t)).toBeNull();
    // Upper-case ids sign the same order.
    expect(await signGiftToken(SECRET, ORDER.toUpperCase(), 3)).toBe(t);
  });

  it("a changed order, version or MAC, a short token and junk are refused", async () => {
    const raw = base64UrlDecode(await signGiftToken(SECRET, ORDER, 1));
    for (const i of [0, 15, 19, 20, 35]) {
      const bad = raw.slice();
      bad[i] = (bad[i] ?? 0) ^ 1;
      expect(await verifyGiftToken(SECRET, base64UrlEncode(bad))).toBeNull();
    }
    expect(await verifyGiftToken(SECRET, base64UrlEncode(raw.subarray(0, 35)))).toBeNull();
    expect(await verifyGiftToken(SECRET, "not a token")).toBeNull();
    expect(await verifyGiftToken(SECRET, "")).toBeNull();
    await expect(signGiftToken(new Uint8Array(16), ORDER, 1)).rejects.toThrow();
    await expect(signGiftToken(SECRET, ORDER, 0)).rejects.toThrow();
  });

  it("the link keeps the token after # and opens outside LINE's browser", async () => {
    const t = await signGiftToken(SECRET, ORDER, 1);
    const url = giftLinkUrl("https://web.test/", t);
    expect(url).toBe(`https://web.test/gift?openExternalBrowser=1#${t}`);
    expect(giftTokenFromHash(new URL(url).hash)).toBe(t);
    expect(giftTokenFromHash("#")).toBeNull();
    expect(giftTokenFromHash("#<script>")).toBeNull();
  });

  it("the share text names neither the product nor the price; LINE gets it encoded", () => {
    const text = giftShareText("memimi", "ゆう", "https://web.test/gift#x");
    expect(text).toBe("ゆうさんからmemimiのプレゼントが届いています。\nhttps://web.test/gift#x");
    expect(lineShareUrl(text)).toBe(`https://line.me/R/share?text=${encodeURIComponent(text)}`);
    expect(lineShareUrl(text)).not.toContain("#");
  });

  it("the order request takes a name, an optional message and a card, never a price", () => {
    const ok = GiftCreateRequest.parse({ productId: ORDER, idempotencyKey: "idem-12345", senderName: " ゆう ", message: " おめでとう\r\nいつもありがとう ", card: "birthday" });
    expect(ok).toMatchObject({ senderName: "ゆう", message: "おめでとう\nいつもありがとう" });
    expect(GiftCreateRequest.safeParse({ ...ok, price: 1 }).success).toBe(false);
    expect(GiftCreateRequest.safeParse({ ...ok, senderName: "" }).success).toBe(false);
    expect(GiftCreateRequest.safeParse({ ...ok, senderName: "あ".repeat(21) }).success).toBe(false);
    expect(GiftCreateRequest.safeParse({ ...ok, senderName: "a\u0007b" }).success).toBe(false);
    expect(GiftCreateRequest.safeParse({ ...ok, message: "あ".repeat(201) }).success).toBe(false);
    expect(GiftCreateRequest.safeParse({ ...ok, message: "a\u0000" }).success).toBe(false);
    expect(GiftCreateRequest.safeParse({ ...ok, card: "secret" }).success).toBe(false);
    expect(GiftCreateRequest.parse({ productId: ORDER, idempotencyKey: "idem-12345", senderName: "ゆう", card: "simple" }).message).toBeUndefined();
  });
});

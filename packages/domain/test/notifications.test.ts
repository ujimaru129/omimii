import { describe, expect, it } from "vitest";
import { isNotificationRoute, newReleaseContent, NotificationSettingsUpdate, PushDeviceRegister, shopShippedContent } from "../src/index";

const P1 = "0f8fad5b-d9cb-469f-a165-70867728950e";
const P2 = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

describe("new-release notification content (ADR-0019)", () => {
  it("names nothing unless details are on", () => {
    const one = newReleaseContent([{ productId: P1, title: "雨の夜", castName: "あおい" }], false);
    expect(one).toEqual({ title: "新作のお知らせ", body: "Like したキャストの新作が出ました", url: `/product/${P1}` });
    const two = newReleaseContent([{ productId: P1, title: "雨の夜", castName: "あおい" }, { productId: P2, title: "朝", castName: "みどり" }], false);
    expect(two.body).toBe("Like したキャストの新作が2件出ました");
    expect(two.url).toBe("/follows");
    expect(JSON.stringify([one, two])).not.toMatch(/あおい|雨の夜|みどり/);
  });

  it("with details: cast and title, grouped and clipped", () => {
    expect(newReleaseContent([{ productId: P1, title: "雨の夜", castName: "あおい" }], true)).toEqual({ title: "あおいの新作", body: "雨の夜", url: `/product/${P1}` });
    const many = newReleaseContent([{ productId: P1, title: "あ".repeat(200), castName: "あおい" }, { productId: P2, title: "朝", castName: "みどり" }], true);
    expect(many.body.length).toBeLessThanOrEqual(120);
    expect(many.body.endsWith("…")).toBe(true);
    expect(() => newReleaseContent([], true)).toThrow();
  });

  it("the app opens only routes the server produces", () => {
    expect(isNotificationRoute(`/product/${P1}`)).toBe(true);
    expect(isNotificationRoute("/follows")).toBe(true);
    expect(isNotificationRoute(`/shop/order/${P1}`)).toBe(true);
    expect(isNotificationRoute("/shop/orders")).toBe(true);
    for (const bad of [`/shop/order/${P1}/x`, "/shop/order/1", "/shop", "/account/delete", `/product/${P1}/../x`, "https://evil.test", `//product/${P1}`, null, 3, "/product/not-a-uuid"]) {
      expect(isNotificationRoute(bad)).toBe(false);
    }
  });

  it("validates tokens and settings", () => {
    expect(PushDeviceRegister.safeParse({ token: "ExponentPushToken[abcdefghijkl0123]", platform: "ios" }).success).toBe(true);
    expect(PushDeviceRegister.safeParse({ token: "ExponentPushToken[abc]", platform: "ios" }).success).toBe(false);
    expect(PushDeviceRegister.safeParse({ token: "fcm:abcdefghijkl0123", platform: "android" }).success).toBe(false);
    const ok = { enabled: true, quietStart: "22:00", quietEnd: "08:00", timeZone: "Asia/Tokyo", showDetails: false };
    expect(NotificationSettingsUpdate.safeParse(ok).success).toBe(true);
    expect(NotificationSettingsUpdate.safeParse({ ...ok, quietEnd: "22:00" }).success).toBe(false);
    expect(NotificationSettingsUpdate.safeParse({ ...ok, quietStart: "22:05" }).success).toBe(false);
    expect(NotificationSettingsUpdate.safeParse({ ...ok, timeZone: "../../etc/passwd" }).success).toBe(false);
    expect(NotificationSettingsUpdate.safeParse({ ...ok, shopUpdates: false }).success).toBe(true);
    expect(NotificationSettingsUpdate.safeParse({ ...ok, shopUpdates: "no" }).success).toBe(false);
  });
});

describe("shop shipped notice content (ADR-0031 §7)", () => {
  it("names the item only with details, never the address or tracking", () => {
    const one = shopShippedContent([{ orderId: P1, title: "アクスタ" }], false);
    expect(one).toEqual({ title: "発送のお知らせ", body: "ご注文の商品を発送しました", url: `/shop/order/${P1}` });
    const two = shopShippedContent([{ orderId: P1, title: "アクスタ" }, { orderId: P2, title: "缶バッジ" }], false);
    expect(two).toEqual({ title: "発送のお知らせ", body: "ご注文の商品を2件発送しました", url: "/shop/orders" });
    expect(JSON.stringify([one, two])).not.toMatch(/アクスタ|缶バッジ/);
    expect(shopShippedContent([{ orderId: P1, title: "アクスタ" }], true).body).toBe("「アクスタ」を発送しました");
    const many = shopShippedContent([{ orderId: P1, title: "あ".repeat(200) }, { orderId: P2, title: "缶バッジ" }], true);
    expect(many.body.length).toBeLessThanOrEqual(120);
    expect(many.url).toBe("/shop/orders");
    expect(() => shopShippedContent([], true)).toThrow();
  });
});

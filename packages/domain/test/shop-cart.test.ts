import { describe, expect, it } from "vitest";
import { AdminShopItemSave, parseShopCart, SHOP_CART_MAX_LINES, ShopCartCheckoutRequest, shopCartAdd, shopCartShipping, shopCartTotal } from "../src/index";

const A = "0f8fad5b-d9cb-469f-a165-70867728950e";
const B = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("shop cart (B41)", () => {
  it("charges shipping once: the highest fee", () => {
    expect(shopCartShipping([{ shippingJpy: 800 }, { shippingJpy: 1200 }, { shippingJpy: 0 }])).toBe(1200);
    expect(shopCartShipping([])).toBe(0);
    expect(shopCartTotal([{ priceJpy: 2000, quantity: 2, shippingJpy: 800 }, { priceJpy: 3000, quantity: 1, shippingJpy: 1200 }])).toBe(8200);
  });

  it("adds items within the per-item and per-cart limits", () => {
    let r = shopCartAdd([], A, 2, 5);
    expect(r).toEqual({ lines: [{ itemId: A, quantity: 2 }], result: "added" });
    r = shopCartAdd(r.lines, A, 4, 5);
    expect(r).toEqual({ lines: [{ itemId: A, quantity: 5 }], result: "capped" });
    r = shopCartAdd(r.lines, B, 1, 3);
    expect(r.lines).toEqual([{ itemId: A, quantity: 5 }, { itemId: B, quantity: 1 }]);
    const full = Array.from({ length: SHOP_CART_MAX_LINES }, (_, n) => ({ itemId: id(n), quantity: 1 }));
    expect(shopCartAdd(full, A, 1, 5).result).toBe("full");
    expect(shopCartAdd(full, id(0), 1, 5).result).toBe("added");
  });

  it("reads only a well-formed cart from storage", () => {
    expect(parseShopCart(null)).toEqual([]);
    expect(parseShopCart("not json")).toEqual([]);
    expect(parseShopCart(JSON.stringify([{ itemId: A, quantity: 1, priceJpy: 1 }]))).toEqual([]); // no prices in a cart
    expect(parseShopCart(JSON.stringify([{ itemId: A, quantity: 1 }, { itemId: A, quantity: 2 }]))).toEqual([{ itemId: A, quantity: 1 }]);
    expect(parseShopCart(JSON.stringify(Array.from({ length: 11 }, (_, n) => ({ itemId: id(n), quantity: 1 }))))).toEqual([]);
  });

  it("the checkout request carries ids and quantities only, each item once", () => {
    const ok = { lines: [{ itemId: A, quantity: 1 }, { itemId: B, quantity: 2 }], idempotencyKey: "cart-key-0001" };
    expect(ShopCartCheckoutRequest.safeParse(ok).success).toBe(true);
    expect(ShopCartCheckoutRequest.safeParse({ ...ok, lines: [{ itemId: A, quantity: 1 }, { itemId: A, quantity: 2 }] }).success).toBe(false);
    expect(ShopCartCheckoutRequest.safeParse({ ...ok, lines: [{ itemId: A, quantity: 1, priceJpy: 1 }] }).success).toBe(false);
    expect(ShopCartCheckoutRequest.safeParse({ ...ok, shippingJpy: 0 }).success).toBe(false);
    expect(ShopCartCheckoutRequest.safeParse({ ...ok, lines: [] }).success).toBe(false);
  });

  it("keeps the shop page paths out of item slugs", () => {
    const slug = AdminShopItemSave.shape.slug;
    for (const v of ["cart", "orders", "prizes"]) expect(slug.safeParse(v).success).toBe(false);
    expect(slug.safeParse("cart-tote").success).toBe(true);
  });
});

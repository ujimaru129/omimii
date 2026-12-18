"use client";
import { parseShopCart, shopCartAdd, type ShopCartLine } from "@mimii/domain";
import { useEffect, useState } from "react";

/**
 * The goods cart (B41) on this browser: item ids and quantities only. Prices, shipping and stock are
 * always the server's (the cart page loads the items, checkout recomputes everything).
 */
const KEY = "shop.cart.v1";
const EVENT = "mimii-cart";

export function readCart(): ShopCartLine[] {
  if (typeof window === "undefined") return [];
  try {
    return parseShopCart(window.localStorage.getItem(KEY));
  } catch {
    return [];
  }
}

export function writeCart(lines: ShopCartLine[]): void {
  try {
    if (lines.length === 0) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, JSON.stringify(lines));
  } catch {
    // Storage full or blocked: the cart lives for this page only.
  }
  window.dispatchEvent(new Event(EVENT));
}

export function addToCart(itemId: string, quantity: number, max: number): "added" | "capped" | "full" {
  const r = shopCartAdd(readCart(), itemId, quantity, max);
  if (r.result !== "full") writeCart(r.lines);
  return r.result;
}

/** Removes items that were bought (called once their order is paid). */
export function removeFromCart(itemIds: string[]): void {
  const left = readCart().filter((l) => !itemIds.includes(l.itemId));
  writeCart(left);
}

const CLEARED = "shop.cart.cleared.v1";

/**
 * Removes a paid cart's items once per cart: opening an old order later must not take out items put
 * in the cart again since.
 */
export function clearPaidCart(cartId: string, itemIds: string[]): void {
  let done: string[] = [];
  try {
    const raw = JSON.parse(window.localStorage.getItem(CLEARED) ?? "[]");
    if (Array.isArray(raw)) done = raw.filter((x): x is string => typeof x === "string");
  } catch {
    done = [];
  }
  if (done.includes(cartId)) return;
  removeFromCart(itemIds);
  try {
    window.localStorage.setItem(CLEARED, JSON.stringify([...done, cartId].slice(-50)));
  } catch {
    // Storage blocked: the items were removed this time.
  }
}

/** The cart, kept in step across tabs and components. */
export function useCart(): ShopCartLine[] | null {
  const [lines, setLines] = useState<ShopCartLine[] | null>(null);
  useEffect(() => {
    const update = () => setLines(readCart());
    update();
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) update();
    };
    window.addEventListener(EVENT, update);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT, update);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return lines;
}

import AsyncStorage from "@react-native-async-storage/async-storage";
import { parseShopCart, shopCartAdd, type ShopCartLine } from "@mimii/domain";
import { useEffect, useState } from "react";

/**
 * The goods cart (B41) on this device: item ids and quantities only. Prices, shipping and stock are
 * always the server's (the cart screen loads the items, checkout recomputes everything). Physical
 * goods are paid with Stripe Checkout in the browser, never through the stores.
 */
const KEY = "shop.cart.v1";
let cache: ShopCartLine[] | null = null;
const listeners = new Set<(l: ShopCartLine[]) => void>();

async function load(): Promise<ShopCartLine[]> {
  if (cache) return cache;
  try {
    cache = parseShopCart(await AsyncStorage.getItem(KEY));
  } catch {
    cache = [];
  }
  return cache;
}

async function save(lines: ShopCartLine[]): Promise<void> {
  cache = lines;
  for (const l of listeners) l(lines);
  try {
    if (lines.length === 0) await AsyncStorage.removeItem(KEY);
    else await AsyncStorage.setItem(KEY, JSON.stringify(lines));
  } catch {
    // Storage unavailable: the cart lives until the app closes.
  }
}

export async function addToCart(itemId: string, quantity: number, max: number): Promise<"added" | "capped" | "full"> {
  const r = shopCartAdd(await load(), itemId, quantity, max);
  if (r.result !== "full") await save(r.lines);
  return r.result;
}

export async function setCartQuantity(itemId: string, quantity: number): Promise<void> {
  await save((await load()).map((l) => (l.itemId === itemId ? { itemId, quantity } : l)));
}

export async function removeFromCart(itemIds: string[]): Promise<void> {
  const lines = await load();
  if (lines.some((l) => itemIds.includes(l.itemId))) await save(lines.filter((l) => !itemIds.includes(l.itemId)));
}

/** The cart, kept in step across screens. null while loading. */
export function useCart(): ShopCartLine[] | null {
  const [lines, setLines] = useState<ShopCartLine[] | null>(cache);
  useEffect(() => {
    let alive = true;
    void load().then((l) => alive && setLines(l));
    listeners.add(setLines);
    return () => {
      alive = false;
      listeners.delete(setLines);
    };
  }, []);
  return lines;
}

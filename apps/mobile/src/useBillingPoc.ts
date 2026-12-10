import { useCallback, useState } from "react";
import Purchases, { PRODUCT_CATEGORY, PURCHASES_ERROR_CODE, type PurchasesError, type PurchasesStoreProduct } from "react-native-purchases";
import { api } from "./api";
import { config } from "./config";

/**
 * Phase0 billing PoC (sandbox only). Rules from PAYMENT.md:
 *  - appUserID is set to the Supabase user id (logIn) and awaited BEFORE any purchase.
 *  - The store's success callback is only provisional: entitlement is shown only after the
 *    server confirms it (POST /v1/billing/sync → grants from server-verified data).
 *  - Prices are shown exactly as the store SDK returns them.
 */
export type BillingPhase = "idle" | "loading" | "purchasing" | "confirming" | "verified" | "pending" | "cancelled" | "error";

let configured = false;

export function useBillingPoc(log: (line: string) => void) {
  const [products, setProducts] = useState<PurchasesStoreProduct[]>([]);
  const [phase, setPhase] = useState<BillingPhase>("idle");
  const [granted, setGranted] = useState<string[]>([]);

  const init = useCallback(async (userId: string) => {
    if (!config.revenueCatKey) throw new Error("EXPO_PUBLIC_REVENUECAT_*_KEY not set");
    if (!configured) {
      Purchases.configure({ apiKey: config.revenueCatKey });
      configured = true;
    }
    setPhase("loading");
    const { customerInfo } = await Purchases.logIn(userId);
    log(`RevenueCat appUserID=${customerInfo.originalAppUserId === userId ? "ok" : "MISMATCH"}`);
    const list = await Purchases.getProducts(config.pocSkus, PRODUCT_CATEGORY.NON_SUBSCRIPTION);
    setProducts(list);
    log(`loaded ${list.length}/${config.pocSkus.length} store products`);
    setPhase("idle");
  }, [log]);

  /** Poll the server for a few seconds; webhooks may lag (B02). Never ask the user to buy again. */
  const confirmWithServer = useCallback(async () => {
    setPhase("confirming");
    for (let i = 0; i < 6; i++) {
      const r = await api.billingSync("revenuecat");
      setGranted(r.grantedTrackIds);
      if (r.status === "verified") {
        setPhase("verified");
        return;
      }
      await new Promise((res) => setTimeout(res, 2000));
    }
    setPhase("pending"); // B02: "確認中" + manual re-sync + support id
  }, []);

  const buy = useCallback(async (p: PurchasesStoreProduct) => {
    setPhase("purchasing");
    try {
      await Purchases.purchaseStoreProduct(p);
      log(`store reported success for ${p.identifier} (provisional)`);
      await confirmWithServer();
    } catch (e) {
      const err = e as PurchasesError;
      if (err.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) {
        setPhase("cancelled"); // not an error (PAYMENT.md)
        return;
      }
      if (err.code === PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR) {
        setPhase("pending"); // Ask to Buy / pending payment: no grant
        return;
      }
      log(`purchase error ${err.code}: ${err.message}`);
      setPhase("error");
    }
  }, [confirmWithServer, log]);

  const restore = useCallback(async () => {
    await Purchases.restorePurchases();
    log("restorePurchases done; confirming with server");
    await confirmWithServer();
  }, [confirmWithServer, log]);

  return { products, phase, granted, init, buy, restore, resync: confirmWithServer };
}

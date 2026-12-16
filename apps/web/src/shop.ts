import type { ShopItemView, ShopOrderStatus } from "@mimii/domain";

export const SHOP_STATUS_LABEL: Record<ShopItemView["status"], string> = {
  on_sale: "販売中",
  upcoming: "販売前",
  sold_out: "完売",
  ended: "販売終了",
};

export const ORDER_STATUS_LABEL: Record<ShopOrderStatus, string> = {
  pending: "お支払いの確認中",
  paid: "お支払い済み",
  closed: "お支払いなし（取り消し）",
  refunded: "返金済み",
  needs_support: "確認中（ご連絡します）",
};

export const FULFILMENT_LABEL = {
  none: "",
  to_ship: "発送準備中",
  hold: "発送を保留中（ご連絡します）",
  shipped: "発送済み",
  canceled: "発送取り消し",
} as const;

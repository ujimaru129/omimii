/**
 * Shared look for app and web (no platform code here).
 * Placeholder artwork until approved images exist: a sound-ripple motif whose colors and origin
 * are derived from a seed (title / name), so the same work looks the same on every surface.
 * `glow` is the hue used for page header gradients (product, cast, player).
 */
export interface ArtTint {
  bg: string;
  fg: string;
  glow: string;
  /** ripple origin, 0..1 of the width/height */
  ox: number;
  oy: number;
}

const PALETTE: Omit<ArtTint, "ox" | "oy">[] = [
  { bg: "#2B2150", fg: "#B9A0FF", glow: "#5B3FD0" },
  { bg: "#1C2A4A", fg: "#8FB8FF", glow: "#2F5FC4" },
  { bg: "#173B37", fg: "#79E0C6", glow: "#1F7F6E" },
  { bg: "#43203A", fg: "#FF9FCB", glow: "#A33A78" },
  { bg: "#3D3119", fg: "#F2C878", glow: "#9A6E1E" },
  { bg: "#3A1E24", fg: "#FF9A8A", glow: "#A3402F" },
];

export function hashSeed(seed: string): number {
  let h = 0;
  for (const ch of seed) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  return h;
}

export function artTint(seed: string): ArtTint {
  const h = hashSeed(seed);
  const base = PALETTE[h % PALETTE.length] ?? { bg: "#2B2150", fg: "#B9A0FF", glow: "#5B3FD0" };
  const corner = (h >>> 3) % 4;
  return { ...base, ox: corner % 2 ? 0.72 : 0.28, oy: corner < 2 ? 0.7 : 0.3 };
}

/**
 * Legal pages: outline only. The operator writes and approves the final texts
 * (docs/operator-setup.md 1); unfilled items must stay visibly marked, never invented.
 */
export type LegalDocId = "terms" | "privacy" | "tokushoho" | "contact";
export const LEGAL_DOCS: Record<LegalDocId, { title: string; sections: { heading: string; items: string[] }[] }> = {
  terms: {
    title: "利用規約",
    sections: [
      { heading: "主な項目", items: ["サービスの内容と利用条件", "アカウントと本人確認", "デジタルコンテンツの購入・利用範囲（個人での視聴に限る）", "禁止事項（録音・複製・再配布・AI学習への利用など）", "返金：デジタルコンテンツのため原則できない。例外は、作品の不具合でサポートでも解決できない場合と、Web で購入した作品の誤購入（購入日を含めて 7 日以内・ファイルを保存していない・再生が 10% 未満）。アプリで購入した作品は App Store / Google Play の規定による。返金を受けた作品は再生・閲覧できなくなり、保存したファイルは削除する。返金が繰り返される場合はお断りすることがある", "サービスの変更・終了、免責、準拠法"] },
    ],
  },
  privacy: {
    title: "プライバシーポリシー",
    sections: [
      { heading: "取得する情報", items: ["メールアドレス（ログイン用）", "購入・返金の記録", "再生位置・推しキャスト", "端末識別子（オフライン再生のライセンス用）", "作品ページの表示・試聴・再生の回数（日ごとの合計のみ。個人・端末とは結び付けません。ブラウザの「トラッキング拒否」設定では送信しません）"] },
      { heading: "主な項目", items: ["利用目的", "第三者提供と委託先（認証・決済・配信）", "保存期間と退会時の扱い", "開示・訂正・削除の請求窓口"] },
    ],
  },
  tokushoho: {
    title: "特定商取引法に基づく表記",
    sections: [
      { heading: "表記項目", items: ["販売事業者", "運営責任者", "所在地", "連絡先", "販売価格（各作品ページに税込で表示）", "支払方法（アプリ：App Store / Google Play、Web：クレジットカード等）", "支払時期（購入手続きの完了時）", "提供時期（決済の確認後すぐ）", "返品・キャンセル（デジタルコンテンツの性質上、原則できません。作品の不具合でサポートでも解決できない場合と、Web で購入した作品の誤購入（購入日を含めて 7 日以内・ファイルを保存していない・再生が 10% 未満）は返金します。アプリでの購入は各ストアの規定によります）"] },
    ],
  },
  contact: {
    title: "お問い合わせ",
    sections: [{ heading: "お問い合わせの前に", items: ["購入が反映されない：アプリはマイページの「購入の復元」、Web は購入完了画面の再読み込みをお試しください", "返金：アプリで購入した作品は購入したストア（App Store / Google Play）で手続きします。Web で購入した作品の不具合・誤購入は、注文番号を添えてお問い合わせください（誤購入は購入日を含めて 7 日以内）", "お問い合わせの際は、表示されている「サポートID」または注文番号をお知らせください"] }],
  },
};
export const LEGAL_PENDING_NOTE = "本文は運営者が作成・確認中です。以下は掲載予定の項目です（運営者確認待ち）。";

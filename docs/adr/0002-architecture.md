# ADR-0002 全体アーキテクチャ

- 状態: 採用（2026-12-10）

## 決定
```
App (Expo) ──JWT──▶ API (Next.js route handlers → @mimii/server) ──SQL functions──▶ Supabase Postgres
   │                     │  ▲ webhooks (RevenueCat / Stripe) → billing_events inbox → drain
   │                     └─ signs 5-min media ticket (HMAC)
   └──── GET /m/<ticket> (Range) ──▶ Media Worker ──▶ R2 private bucket (delivery/)
Previews: R2 public bucket (previews/, 審査済みのみ) ※ 独立した短尺ファイル
```
- **認可はすべてサーバー**：クライアントは Supabase の anon キーで Auth のみ使用。テーブル・関数は anon/authenticated から完全に遮断（RLS 有効＋FORCE、ポリシーなし、GRANT 剥奪、関数 EXECUTE 剥奪）。
- **業務トランザクションは Postgres 関数**（`apply_verified_purchase`、`apply_refund`、`create_checkout_order`、`publish_product` 等）。PgBouncer/Supavisor のトランザクションモードでも 1 呼び出し＝1 トランザクションで整合する。
- **API は Web 標準ハンドラ**：Next.js でも他ランタイムでも同じ関数を使える。テストもハンドラを直接呼ぶ。
- **メディアは DB 非依存で検証**：チケットに object key・user・track・asset version・用途・期限を入れ HMAC 署名。Worker は DB を見ない。

## 却下した案
- PostgREST 直接アクセス＋RLS ポリシー：管理系の複雑な認可と監査を RLS で表現するのは誤りやすい。将来、読み取り専用の限定ポリシーを足す場合はテストとセット。
- R2 の署名付き URL を直接配布：期限・ユーザー紐付け・ログ除去・Range 挙動を自前で制御できない。

## 未決
ホスティング先（open-questions B10）。Next.js の `runtime = "nodejs"`（pg 利用）。

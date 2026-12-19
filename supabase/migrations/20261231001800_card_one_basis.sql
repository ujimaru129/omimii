-- Download cards: one way of counting (ADR-0040 §15, 2026-12-19, the operator's decision). Every batch counts its
-- cards when sold (card_sales), on the list price; a redemption (an order of provider 'card') only grants the
-- work and is never a sale or a royalty. No batch was issued in production before card sales, so the per-batch
-- royalty_basis ('sold' / 'redeemed') goes. settlement_settings.fee_card_bps is no longer used (kept, not shown).

create or replace function public.royalty_live_events(p_env text)
returns table(order_id uuid, kind text, natural_month date, cast_id uuid, product_id uuid, provider text,
              contract_id uuid, agency_id uuid, gross bigint, tax bigint, fee bigint, net bigint, base bigint,
              rate_bps integer, royalty_base text, royalty_months integer, period_start timestamptz, period_end timestamptz,
              in_period boolean, royalty_e4 bigint, withholding boolean, review text, fee_source text, fee_report_id uuid)
language sql stable set search_path = public as $$
  with s as (select * from public.settlement_settings where id),
  pf as (select * from public.payout_order_fees(p_env)),
  o as (
    select o.id, o.provider, o.state, o.paid_at, o.refunded_at, o.product_id, p.cast_id, p.published_at,
           case when o.currency = 'JPY' then coalesce(o.amount_minor, 0) else 0 end as gross,
           o.currency, k.id as contract_id, k.agency_id,
           k.royalty_bps,
           k.royalty_months, k.royalty_base, k.withholding,
           pf.fee as actual_fee, pf.report_id as fee_report_id
      from public.orders o
      join public.products p on p.id = o.product_id
      left join pf on pf.order_id = o.id
      left join lateral (select * from public.cast_contracts c where c.cast_id = p.cast_id and c.starts_at <= o.paid_at
                          order by c.starts_at desc limit 1) k on true
     where o.environment = p_env and o.paid_at is not null and o.state in ('paid','partially_refunded','refunded','revoked')
       -- Download cards count when sold (card_sales, below): a redemption is never a sale.
       and o.provider <> 'card'
  ),
  a as (
    select o.*, (o.gross * 10000 / (10000 + s.tax_rate_bps))::bigint as ex_tax,
           coalesce(o.actual_fee,
             (o.gross * case o.provider when 'apple' then s.fee_apple_bps when 'google' then s.fee_google_bps else s.fee_stripe_bps end / 10000)::bigint) as fee,
           case when o.actual_fee is null then 'estimate' else 'actual' end as fee_source,
           coalesce(o.published_at, o.paid_at) as period_start,
           coalesce(o.published_at, o.paid_at) + make_interval(months => o.royalty_months) as period_end
      from o cross join s
  ),
  sale as (
    select a.id as order_id, 'sale'::text as kind, public.jst_month(a.paid_at) as natural_month, a.cast_id, a.product_id, a.provider,
           a.contract_id, a.agency_id, a.gross, a.gross - a.ex_tax as tax, a.fee, a.ex_tax - a.fee as net,
           case when a.royalty_base = 'gross' then a.ex_tax else a.ex_tax - a.fee end as base,
           coalesce(a.royalty_bps, 0) as rate_bps, coalesce(a.royalty_base, 'net') as royalty_base, a.royalty_months,
           a.period_start, a.period_end,
           (a.royalty_months is null or a.paid_at < a.period_end) as in_period,
           coalesce(a.withholding, false) as withholding,
           case when a.currency <> 'JPY' then 'currency' when a.contract_id is null then 'no_contract'
                when a.royalty_bps is null then 'no_rate' when a.state = 'partially_refunded' then 'partial_refund' end as review,
           a.state, a.refunded_at, a.fee_source, a.fee_report_id
      from a
  ),
  sale_e4 as (
    select sale.*, case when sale.in_period then sale.base * sale.rate_bps else 0 end::bigint as royalty_e4 from sale
  ),
  -- Card sales: a sale (+) or a shop's return (−), on the list price (the batch's price per card,
  -- not what a shop pays: the statement never shows a wholesale price), no fee, at the record's rate, else the
  -- contract's card rate, else its rate.
  cs as (
    select x.id, x.kind, public.card_sale_at(x.sold_on) as at, b.product_id, p.cast_id, p.published_at,
           (x.quantity::bigint * b.unit_price_jpy) as gross,
           k.id as contract_id, k.agency_id, coalesce(x.royalty_bps, k.card_royalty_bps, k.royalty_bps) as royalty_bps,
           k.royalty_months, k.withholding
      from public.card_sales x
      join public.card_batches b on b.id = x.batch_id
      join public.products p on p.id = b.product_id
      left join lateral (select * from public.cast_contracts c where c.cast_id = p.cast_id and c.starts_at <= public.card_sale_at(x.sold_on)
                          order by c.starts_at desc limit 1) k on true
     where x.environment = p_env
  ),
  cs_e as (
    select cs.*, (cs.gross * 10000 / (10000 + s.tax_rate_bps))::bigint as ex_tax,
           coalesce(cs.published_at, cs.at) as period_start,
           coalesce(cs.published_at, cs.at) + make_interval(months => cs.royalty_months) as period_end,
           (cs.royalty_months is null or cs.at < coalesce(cs.published_at, cs.at) + make_interval(months => cs.royalty_months)) as in_period,
           case when cs.kind = 'return' then -1 else 1 end as sign
      from cs cross join s
  )
  select order_id, kind, natural_month, cast_id, product_id, provider, contract_id, agency_id, gross, tax, fee, net, base,
         rate_bps, royalty_base, royalty_months, period_start, period_end, in_period, royalty_e4, withholding, review,
         fee_source, fee_report_id
    from sale_e4
  union all
  select x.order_id, 'refund', public.jst_month(x.refunded_at), x.cast_id, x.product_id, x.provider,
         coalesce(e.contract_id, x.contract_id), coalesce(e.agency_id, x.agency_id),
         -coalesce(e.gross, x.gross), -coalesce(e.tax, x.tax), -coalesce(e.fee, x.fee), -coalesce(e.net, x.net), -coalesce(e.base, x.base),
         coalesce(e.rate_bps, x.rate_bps), coalesce(e.royalty_base, x.royalty_base), coalesce(e.royalty_months, x.royalty_months),
         coalesce(e.period_start, x.period_start), coalesce(e.period_end, x.period_end), coalesce(e.in_period, x.in_period),
         -coalesce(e.royalty_e4, x.royalty_e4), coalesce(e.withholding, x.withholding),
         case when coalesce(e.review, x.review) = 'currency' then 'currency' end,
         coalesce(e.fee_source, x.fee_source), case when e.order_id is null then x.fee_report_id else e.fee_report_id end
    from sale_e4 x
    left join public.royalty_entries e on e.order_id = x.order_id and e.kind = 'sale'
   where x.state in ('refunded','revoked') and x.refunded_at is not null
  union all
  select c.id, case when c.kind = 'return' then 'refund' else 'sale' end, public.jst_month(c.at), c.cast_id, c.product_id, 'card',
         c.contract_id, c.agency_id, c.sign * c.gross, c.sign * (c.gross - c.ex_tax), 0::bigint, c.sign * c.ex_tax,
         c.sign * c.ex_tax, coalesce(c.royalty_bps, 0), 'gross', c.royalty_months, c.period_start, c.period_end,
         c.in_period, case when c.in_period then c.sign * c.ex_tax * coalesce(c.royalty_bps, 0) else 0 end::bigint,
         coalesce(c.withholding, false),
         case when c.contract_id is null then 'no_contract' when c.royalty_bps is null then 'no_rate' end,
         'estimate', null::uuid
    from cs_e c
$$;

alter table public.card_batches drop column royalty_basis;

revoke execute on function public.royalty_live_events(text) from public, anon, authenticated;

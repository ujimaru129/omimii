-- Goods and box lotteries (ADR-0031). Behind FEATURE_SHOP_GOODS / FEATURE_SHOP_LOTTERY (default OFF).
--
-- Kept apart from the content orders (orders / purchase_grants / royalties): a shop order never
-- creates a purchase grant, and content royalty reports never count shop sales.
--
-- Rules (sibling of apply_verified_purchase, CLAUDE.md):
--   * A shop order becomes paid, takes stock and draws prizes ONLY in apply_verified_shop_payment(),
--     called from a verified path: the Checkout Session re-read from Stripe, a store purchase confirmed
--     by RevenueCat's REST API, or the authenticated user's billing sync (also REST-verified).
--     A client's claim never pays an order.
--   * Refunds go through apply_shop_refund(); a refunded / revoked order is never paid again.
--   * Draws use the server's CSPRNG (gen_random_uuid → pg_strong_random), weighted by what is left.
--   * Every table: RLS forced, no client grants (20261210000900_security.sql defaults).

-- ---------------------------------------------------------------- items
create table public.shop_items (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  kind text not null check (kind in ('goods','lottery')),
  -- physical: every prize is shipped; digital: every prize is a lottery-only bonus item (no mixing).
  lottery_mode text check (lottery_mode in ('physical','digital')),
  title text not null check (char_length(title) between 1 and 80),
  description text not null default '' check (char_length(description) <= 2000),
  -- Lottery rules shown above the buy button (prizes, odds are the remaining counts, no blanks).
  notes text not null default '' check (char_length(notes) <= 2000),
  cast_id uuid references public.casts(id),
  -- Digital lottery: the prizes are bonus items of this product flagged lottery_only.
  product_id uuid references public.products(id),
  price_jpy int not null check (price_jpy between 100 and 100000),
  -- Flat per order (not per piece). Zero for digital lotteries.
  shipping_jpy int not null default 0 check (shipping_jpy between 0 and 10000),
  -- Goods: pieces. Lottery: draws (sum of the prize counts, set at publish). Reservations are taken
  -- out of stock_left at checkout and returned when they lapse.
  stock_total int not null default 0 check (stock_total between 0 and 1000000),
  stock_left int not null default 0 check (stock_left >= 0 and stock_left <= stock_total),
  max_per_order int not null default 5 check (max_per_order between 1 and 50),
  -- Shown to buyers: e.g. "2027年2月下旬より順次発送".
  ships_note text not null default '' check (char_length(ships_note) <= 200),
  status text not null default 'draft' check (status in ('draft','published','closed')),
  sale_starts_at timestamptz,
  sale_ends_at timestamptz,
  image_url text,
  image_approved boolean not null default false,
  created_by uuid not null,
  published_by uuid,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'lottery') = (lottery_mode is not null)),
  check (lottery_mode is distinct from 'digital' or (product_id is not null and shipping_jpy = 0)),
  check (sale_ends_at is null or sale_starts_at is null or sale_ends_at > sale_starts_at),
  check (status = 'draft' or published_at is not null)
);
create index shop_items_status on public.shop_items(status, sale_starts_at);

alter table public.shop_items enable row level security;
alter table public.shop_items force row level security;
revoke all on public.shop_items from public, anon, authenticated;

create table public.lottery_prizes (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.shop_items(id) on delete cascade,
  position int not null check (position between 1 and 30),
  rank_label text not null check (char_length(rank_label) between 1 and 12),
  title text not null check (char_length(title) between 1 and 80),
  description text not null default '' check (char_length(description) <= 500),
  quantity_total int not null check (quantity_total between 1 and 100000),
  quantity_left int not null check (quantity_left >= 0 and quantity_left <= quantity_total),
  image_url text,
  image_approved boolean not null default false,
  -- Digital lotteries only: the lottery-only bonus item handed out.
  bonus_id uuid references public.bonus_items(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (item_id, position) deferrable initially deferred
);
create index lottery_prizes_bonus on public.lottery_prizes(bonus_id) where bonus_id is not null;

alter table public.lottery_prizes enable row level security;
alter table public.lottery_prizes force row level security;
revoke all on public.lottery_prizes from public, anon, authenticated;

-- Store (IAP consumable) products for digital lotteries in the app. One purchase = `draws` draws.
create table public.shop_skus (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.shop_items(id),
  provider text not null check (provider in ('apple','google')),
  external_id text not null check (char_length(external_id) between 3 and 150),
  environment text not null default 'any' check (environment in ('any','sandbox','production')),
  draws int not null default 1 check (draws between 1 and 10),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (provider, external_id)
);

alter table public.shop_skus enable row level security;
alter table public.shop_skus force row level security;
revoke all on public.shop_skus from public, anon, authenticated;

-- A store product id is either a content SKU or a shop SKU, never both (the webhook routes by it).
create function public.shop_skus_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.skus where provider = NEW.provider and external_id = NEW.external_id) then
    raise exception 'conflict: store product id is a content sku' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.shop_items where id = NEW.item_id and kind = 'lottery' and lottery_mode = 'digital') then
    raise exception 'invalid_input: store products are for digital lotteries only' using errcode = 'P0001';
  end if;
  return NEW;
end; $$;
create trigger shop_skus_guard before insert or update on public.shop_skus
  for each row execute function public.shop_skus_guard();

create function public.skus_not_shop_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.shop_skus where provider = NEW.provider and external_id = NEW.external_id) then
    raise exception 'conflict: store product id is a shop sku' using errcode = 'P0001';
  end if;
  return NEW;
end; $$;
create trigger skus_not_shop_guard before insert or update of provider, external_id on public.skus
  for each row execute function public.skus_not_shop_guard();

-- ---------------------------------------------------------------- orders
create table public.shop_orders (
  id uuid primary key default gen_random_uuid(),
  -- set null on account deletion: the row is kept (anonymised) for accounting.
  user_id uuid references auth.users(id) on delete set null,
  item_id uuid not null references public.shop_items(id),
  provider text not null check (provider in ('stripe','apple','google')),
  environment text not null check (environment in ('sandbox','production')),
  state text not null check (state in ('created','pending','paid','failed','canceled','refunded','partially_refunded','revoked')),
  quantity int not null check (quantity between 1 and 50),
  unit_price_jpy int not null check (unit_price_jpy >= 0),
  shipping_jpy int not null default 0 check (shipping_jpy >= 0),
  amount_minor bigint not null check (amount_minor >= 0),
  currency char(3) not null default 'JPY' check (currency ~ '^[A-Z]{3}$'),
  sku_external_id text,
  external_tx_id text,
  provider_session_id text,
  idempotency_key text,
  -- Stock: reserved at checkout (until reserved_until), committed when paid, released when the
  -- reservation lapses, returned on refund before shipping. oversold: paid after the reservation
  -- lapsed and nothing was left (flagged, nothing drawn or shipped; the operator refunds).
  stock_state text not null default 'none' check (stock_state in ('none','reserved','committed','released','returned','oversold')),
  reserved_until timestamptz,
  needs_review boolean not null default false,
  review_note text,
  -- From the verified Stripe session only: {name, postalCode, state, city, line1, line2, phone}.
  shipping jsonb,
  fulfilment text not null default 'none' check (fulfilment in ('none','to_ship','hold','shipped','canceled')),
  shipped_at timestamptz,
  tracking_note text check (tracking_note is null or char_length(tracking_note) <= 200),
  shipping_purged_at timestamptz,
  paid_at timestamptz,
  refunded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, environment, external_tx_id),
  unique (provider, environment, provider_session_id),
  unique (user_id, idempotency_key),
  check ((stock_state = 'reserved') = (reserved_until is not null)),
  check (fulfilment <> 'shipped' or shipped_at is not null)
);
create index shop_orders_user on public.shop_orders(user_id, created_at desc);
create index shop_orders_open on public.shop_orders(reserved_until) where stock_state = 'reserved';
create index shop_orders_fulfilment on public.shop_orders(fulfilment, paid_at) where fulfilment in ('to_ship','hold');

alter table public.shop_orders enable row level security;
alter table public.shop_orders force row level security;
revoke all on public.shop_orders from public, anon, authenticated;

create table public.lottery_draws (
  order_id uuid not null references public.shop_orders(id),
  seq int not null check (seq between 1 and 50),
  prize_id uuid not null references public.lottery_prizes(id),
  user_id uuid references auth.users(id) on delete set null,
  drawn_at timestamptz not null default now(),
  -- Refund / chargeback: a digital prize can no longer be opened. Prizes never return to the box
  -- (the odds others saw stay true).
  revoked_at timestamptz,
  primary key (order_id, seq)
);
create index lottery_draws_user on public.lottery_draws(user_id) where revoked_at is null;
create index lottery_draws_prize on public.lottery_draws(prize_id);

alter table public.lottery_draws enable row level security;
alter table public.lottery_draws force row level security;
revoke all on public.lottery_draws from public, anon, authenticated;

-- The webhook inbox links an event to the shop order it paid / refunded (support lookups).
alter table public.billing_events add column shop_order_id uuid references public.shop_orders(id);
create index billing_events_shop_order on public.billing_events(shop_order_id) where shop_order_id is not null;

-- ---------------------------------------------------------------- lottery-only bonus items
-- A digital prize is a bonus item of the lottery's product that buyers of the product do NOT get:
-- it is left out of the product's bonus list, licenses, purchase-code copies and release-on-sale.
alter table public.bonus_items add column lottery_only boolean not null default false;

create or replace function public.bonus_release_if_sold(p_product uuid)
returns void language sql set search_path = public as $$
  update public.bonus_items b set released_at = now()
   where b.product_id = p_product and b.approved and not b.blocked and b.released_at is null and not b.lottery_only
     and exists (select 1 from public.orders o where o.product_id = p_product and o.state in ('paid','partially_refunded'));
$$;

create or replace function public.bonus_wallpapers_visible(p_product uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.bonus_items b where b.product_id = p_product and b.kind = 'wallpaper'
                    and b.state = 'ready' and b.approved and not b.blocked and not b.lottery_only);
$$;

create or replace function public.issue_bonus_license(
  p_user uuid, p_product uuid, p_device text, p_environment text, p_ttl interval)
returns table(license_id uuid, expires_at timestamptz, issued_at timestamptz)
language plpgsql set search_path = public as $$
declare v_id uuid; v_iat timestamptz := now(); v_exp timestamptz;
begin
  if not public.has_bonus_access(p_user, p_product, p_environment) then
    raise exception 'forbidden: no entitlement' using errcode = 'P0001';
  end if;
  -- Only voice and video are kept offline; a product without any has nothing to license.
  if not exists (select 1 from public.bonus_items b
                  where b.product_id = p_product and b.kind in ('audio','video') and not b.lottery_only
                    and b.state = 'ready' and b.approved and not b.blocked) then
    raise exception 'not_ready: no bonus to keep offline' using errcode = 'P0001';
  end if;
  if public.other_licensed_devices(p_user, p_device) >= 5 then
    raise exception 'device_limit: too many devices' using errcode = 'P0001';
  end if;
  v_exp := v_iat + p_ttl;
  update public.bonus_licenses bl set revoked_at = now()
   where bl.user_id = p_user and bl.product_id = p_product and bl.device_id = p_device and bl.revoked_at is null;
  insert into public.bonus_licenses(user_id, product_id, device_id, environment, issued_at, expires_at)
  values (p_user, p_product, p_device, p_environment, v_iat, v_exp) returning id into v_id;
  return query select v_id, v_exp, v_iat;
end; $$;

-- The flag is fixed once the item is in a published lottery or has been handed out / released.
create function public.bonus_lottery_only_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if NEW.lottery_only is distinct from OLD.lottery_only then
    if OLD.released_at is not null then
      raise exception 'bonus_released: a bonus buyers have had cannot change lottery_only' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.lottery_prizes lp join public.shop_items si on si.id = lp.item_id
                where lp.bonus_id = OLD.id and si.status <> 'draft') then
      raise exception 'conflict: the bonus is a prize of a published lottery' using errcode = 'P0001';
    end if;
  end if;
  return NEW;
end; $$;
create trigger bonus_lottery_only_guard before update of lottery_only on public.bonus_items
  for each row execute function public.bonus_lottery_only_guard();

-- Whether the user won (and still holds) this digital prize.
create function public.has_prize_access(p_user uuid, p_bonus uuid, p_environment text)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.lottery_draws d
      join public.lottery_prizes lp on lp.id = d.prize_id
      join public.shop_orders o on o.id = d.order_id
     where d.user_id = p_user and lp.bonus_id = p_bonus and d.revoked_at is null
       and o.environment = p_environment and o.state in ('paid','partially_refunded'));
$$;

-- ---------------------------------------------------------------- sale state
create function public.shop_item_on_sale(p_item uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.shop_items i
                  where i.id = p_item and i.status = 'published'
                    and (i.sale_starts_at is null or i.sale_starts_at <= now())
                    and (i.sale_ends_at is null or i.sale_ends_at > now()));
$$;

-- ---------------------------------------------------------------- checkout / reservation
-- Opens an order and reserves its stock. Stripe: the API then opens a Checkout Session for it.
-- Store (apple/google): the app reserves first, then buys the consumable; the verified purchase
-- pays the oldest open reservation of that item.
create function public.create_shop_order(
  p_user uuid, p_item uuid, p_quantity int, p_idempotency_key text, p_environment text,
  p_provider text, p_hold interval, p_sku_external_id text default null)
returns table(order_id uuid, reused boolean, amount_minor bigint, unit_price_jpy int, shipping_jpy int,
              quantity int, title text, kind text, lottery_mode text, reserved_until timestamptz, state text)
language plpgsql set search_path = public as $$
declare
  v_item public.shop_items%rowtype;
  v_order public.shop_orders%rowtype;
  v_qty int := p_quantity;
  v_sku public.shop_skus%rowtype;
begin
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 128 then
    raise exception 'invalid_input: idempotency key' using errcode = 'P0001';
  end if;
  if p_provider not in ('stripe','apple','google') or p_environment not in ('sandbox','production') then
    raise exception 'invalid_input: provider/environment' using errcode = 'P0001';
  end if;
  if p_hold < interval '10 minutes' or p_hold > interval '2 hours' then
    raise exception 'invalid_input: hold' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shopcheckout:' || p_user, 0));

  select * into v_order from public.shop_orders o where o.user_id = p_user and o.idempotency_key = p_idempotency_key;
  if found then
    if v_order.item_id <> p_item or v_order.provider <> p_provider then
      raise exception 'conflict: idempotency key reused for another item' using errcode = 'P0001';
    end if;
    select * into v_item from public.shop_items where id = v_order.item_id;
    return query select v_order.id, true, v_order.amount_minor, v_order.unit_price_jpy, v_order.shipping_jpy,
                        v_order.quantity, v_item.title, v_item.kind, v_item.lottery_mode, v_order.reserved_until, v_order.state;
    return;
  end if;

  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'unknown_user: %', p_user using errcode = 'P0001';
  end if;
  select * into v_item from public.shop_items where id = p_item for update;
  if not found or not public.shop_item_on_sale(p_item) then
    raise exception 'not_for_sale: item %', p_item using errcode = 'P0001';
  end if;

  if p_provider = 'stripe' then
    if p_sku_external_id is not null then
      raise exception 'invalid_input: sku is for store purchases' using errcode = 'P0001';
    end if;
  else
    -- In the app only digital prizes are sold, and only through the store (Apple 3.1.1).
    if v_item.lottery_mode is distinct from 'digital' then
      raise exception 'not_for_sale: store purchases are for digital lotteries only' using errcode = 'P0001';
    end if;
    select * into v_sku from public.shop_skus s
     where s.provider = p_provider and s.external_id = p_sku_external_id and s.item_id = p_item
       and s.active and s.environment in ('any', p_environment);
    if not found then
      raise exception 'not_for_sale: no store product' using errcode = 'P0001';
    end if;
    v_qty := v_sku.draws;
  end if;
  if v_qty is null or v_qty < 1 or v_qty > v_item.max_per_order then
    raise exception 'invalid_input: quantity' using errcode = 'P0001';
  end if;

  -- Holding stock is limited per account, so nobody can lock a sale up by opening checkouts.
  if (select count(*) from public.shop_orders o
       where o.user_id = p_user and o.stock_state = 'reserved' and o.environment = p_environment) >= 3 then
    raise exception 'too_many_open_orders: finish or wait for open checkouts' using errcode = 'P0001';
  end if;

  update public.shop_items set stock_left = stock_left - v_qty, updated_at = now()
   where id = p_item and stock_left >= v_qty;
  if not found then
    raise exception 'sold_out: item %', p_item using errcode = 'P0001';
  end if;

  insert into public.shop_orders(user_id, item_id, provider, environment, state, quantity, unit_price_jpy, shipping_jpy,
                                 amount_minor, sku_external_id, idempotency_key, stock_state, reserved_until)
  values (p_user, p_item, p_provider, p_environment, case when p_provider = 'stripe' then 'created' else 'pending' end,
          v_qty, v_item.price_jpy, v_item.shipping_jpy, v_item.price_jpy::bigint * v_qty + v_item.shipping_jpy,
          p_sku_external_id, p_idempotency_key, 'reserved', now() + p_hold)
  returning * into v_order;

  return query select v_order.id, false, v_order.amount_minor, v_order.unit_price_jpy, v_order.shipping_jpy,
                      v_order.quantity, v_item.title, v_item.kind, v_item.lottery_mode, v_order.reserved_until, v_order.state;
end; $$;

-- Gives a reservation back to the stock. The caller holds the order row lock.
create function public.shop_release_reservation(p_order uuid)
returns void language plpgsql set search_path = public as $$
declare v_order public.shop_orders%rowtype;
begin
  select * into v_order from public.shop_orders where id = p_order;
  if not found or v_order.stock_state <> 'reserved' then return; end if;
  update public.shop_items set stock_left = stock_left + v_order.quantity, updated_at = now() where id = v_order.item_id;
  update public.shop_orders set stock_state = 'released', reserved_until = null, updated_at = now() where id = p_order;
end; $$;

-- Scheduled: reservations past their hold go back to the stock. An unpaid store reservation is
-- closed (a late store purchase still pays it, taking stock again or flagging it oversold).
create function public.release_expired_shop_reservations(p_limit int default 200)
returns int language plpgsql set search_path = public as $$
declare v_id uuid; v_n int := 0;
begin
  for v_id in
    select o.id from public.shop_orders o
     where o.stock_state = 'reserved' and o.reserved_until < now() and o.state in ('created','pending')
     order by o.reserved_until limit p_limit
     for update skip locked
  loop
    -- A payment holding this order's lock wins; the next run looks again (never wait here: the
    -- payment takes the lock before the row, this loop the row before the lock).
    continue when not pg_try_advisory_xact_lock(hashtextextended('shoporder:' || v_id, 0));
    -- Re-check under the lock: the payment may have just committed the stock.
    if exists (select 1 from public.shop_orders where id = v_id and stock_state = 'reserved' and state in ('created','pending')) then
      perform public.shop_release_reservation(v_id);
      update public.shop_orders set state = case when provider = 'stripe' then state else 'canceled' end, updated_at = now()
       where id = v_id;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end; $$;

-- Stripe checkout ended without payment ('failed' | 'canceled'), or is waiting ('pending').
create function public.close_unpaid_shop_order(p_order uuid, p_state text)
returns text language plpgsql set search_path = public as $$
declare v_state text;
begin
  if p_state not in ('failed','canceled','pending') then
    raise exception 'invalid_input: state %', p_state using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || p_order, 0));
  select state into v_state from public.shop_orders where id = p_order for update;
  if not found then return 'not_found'; end if;
  if v_state not in ('created','pending') then return v_state; end if;
  if p_state = 'pending' then
    update public.shop_orders set state = 'pending', updated_at = now() where id = p_order;
    return 'pending';
  end if;
  perform public.shop_release_reservation(p_order);
  update public.shop_orders set state = p_state, updated_at = now() where id = p_order;
  return p_state;
end; $$;

-- ---------------------------------------------------------------- drawing
-- Uniform integer in [0, p_n) from the server CSPRNG: the first 48 bits of a v4 UUID are random
-- (pg_strong_random). Modulo bias is below 2^-28 for boxes up to 1,000,000 draws.
create function public.shop_random_below(p_n bigint)
returns bigint language sql volatile set search_path = public as $$
  select (('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))::bit(48)::bigint) % p_n;
$$;

-- Draws p_count prizes for an order, weighted by what is left in the box. Caller holds the order lock.
create function public.shop_draw(p_order uuid, p_item uuid, p_user uuid, p_count int)
returns void language plpgsql set search_path = public as $$
declare
  v_total bigint; v_pick bigint; v_acc bigint; v_prize record; v_chosen uuid; v_bonus uuid;
  v_seq int := coalesce((select max(seq) from public.lottery_draws where order_id = p_order), 0);
begin
  -- Lock the box (all prizes, in a fixed order) for the whole draw.
  perform 1 from public.lottery_prizes where item_id = p_item order by position for update;
  for i in 1..p_count loop
    select coalesce(sum(quantity_left), 0) into v_total from public.lottery_prizes where item_id = p_item;
    if v_total <= 0 then
      raise exception 'internal: lottery box is empty' using errcode = 'P0001';
    end if;
    v_pick := public.shop_random_below(v_total);
    v_acc := 0; v_chosen := null;
    for v_prize in select id, quantity_left, bonus_id from public.lottery_prizes
                    where item_id = p_item and quantity_left > 0 order by position loop
      v_acc := v_acc + v_prize.quantity_left;
      if v_pick < v_acc then v_chosen := v_prize.id; v_bonus := v_prize.bonus_id; exit; end if;
    end loop;
    update public.lottery_prizes set quantity_left = quantity_left - 1, updated_at = now() where id = v_chosen;
    v_seq := v_seq + 1;
    insert into public.lottery_draws(order_id, seq, prize_id, user_id) values (p_order, v_seq, v_chosen, p_user);
    if v_bonus is not null then
      -- Handed out: from now on it can only be blocked, not deleted.
      update public.bonus_items set released_at = now() where id = v_bonus and released_at is null and approved and not blocked;
    end if;
  end loop;
end; $$;

-- ---------------------------------------------------------------- verified payment
-- Pays a shop order that the SERVER has verified with the provider. Never call this from a client
-- claim. Idempotent; never pays a refunded / revoked order again; never moves an order to another
-- user; Stripe amounts must match the order. Takes the stock (or flags oversold), sets shipping,
-- and draws the prizes of a lottery.
create function public.apply_verified_shop_payment(
  p_provider text,          -- apple | google | stripe
  p_environment text,       -- sandbox | production
  p_user uuid,
  p_external_tx_id text,
  p_amount_minor bigint,
  p_currency text,
  p_paid_at timestamptz,
  p_order_id uuid default null,         -- Stripe: our order id from the session metadata
  p_session_id text default null,
  p_sku_external_id text default null,  -- store: the consumable bought
  p_shipping jsonb default null)        -- Stripe: address collected by Checkout
returns table(order_id uuid, outcome text)
language plpgsql set search_path = public as $$
declare
  v_order public.shop_orders%rowtype;
  v_item public.shop_items%rowtype;
  v_sku public.shop_skus%rowtype;
  v_found boolean := false;
begin
  if p_external_tx_id is null or p_user is null then
    raise exception 'invalid_input: tx id and user required' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shoptx:' || p_provider || ':' || p_environment || ':' || p_external_tx_id, 0));
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'unknown_user: %', p_user using errcode = 'P0001';
  end if;

  select * into v_order from public.shop_orders o
   where o.provider = p_provider and o.environment = p_environment and o.external_tx_id = p_external_tx_id;
  v_found := found;

  if not v_found and p_provider = 'stripe' then
    if p_order_id is null then
      raise exception 'invalid_input: stripe payment without order' using errcode = 'P0001';
    end if;
    select * into v_order from public.shop_orders o where o.id = p_order_id;
    v_found := found;
    if not v_found then
      raise exception 'unknown_order: %', p_order_id using errcode = 'P0001';
    end if;
  elsif not v_found then
    -- Store purchase: the consumable names the lottery and the number of draws.
    select * into v_sku from public.shop_skus s where s.provider = p_provider and s.external_id = p_sku_external_id;
    if not found then
      raise exception 'unknown_sku: % %', p_provider, p_sku_external_id using errcode = 'P0001';
    end if;
    if v_sku.environment not in ('any', p_environment) then
      raise exception 'environment_mismatch: sku % is %', p_sku_external_id, v_sku.environment using errcode = 'P0001';
    end if;
    -- One store purchase at a time per user and consumable picks its reservation.
    perform pg_advisory_xact_lock(hashtextextended('shopsku:' || p_user || ':' || p_sku_external_id, 0));
    -- The user's oldest open reservation for this consumable (reserved before buying in the app).
    select * into v_order from public.shop_orders o
     where o.user_id = p_user and o.item_id = v_sku.item_id and o.provider = p_provider and o.environment = p_environment
       and o.external_tx_id is null and o.sku_external_id = p_sku_external_id and o.state in ('created','pending','canceled')
     order by (o.stock_state = 'reserved') desc, o.created_at
     limit 1;
    v_found := found;
    if not v_found then
      -- Bought without a reservation (e.g. a store retry after the hold lapsed): stock is taken below.
      select * into v_item from public.shop_items where id = v_sku.item_id;
      insert into public.shop_orders(user_id, item_id, provider, environment, state, quantity, unit_price_jpy, shipping_jpy,
                                     amount_minor, sku_external_id, stock_state)
      values (p_user, v_sku.item_id, p_provider, p_environment, 'pending', v_sku.draws, v_item.price_jpy, 0,
              v_item.price_jpy::bigint * v_sku.draws, p_sku_external_id, 'none')
      returning * into v_order;
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || v_order.id, 0));
  select * into v_order from public.shop_orders where id = v_order.id for update;
  select * into v_item from public.shop_items where id = v_order.item_id for update;

  if v_order.provider <> p_provider or v_order.environment <> p_environment then
    raise exception 'order_mismatch: provider/environment' using errcode = 'P0001';
  end if;
  if v_order.user_id is distinct from p_user then
    update public.shop_orders set needs_review = true, review_note = 'ownership conflict', updated_at = now() where id = v_order.id;
    return query select v_order.id, 'ownership_conflict'::text;
    return;
  end if;
  if v_order.external_tx_id is not null and v_order.external_tx_id <> p_external_tx_id then
    raise exception 'order_mismatch: already paid by another transaction' using errcode = 'P0001';
  end if;
  if v_order.state in ('refunded','revoked') then
    return query select v_order.id, 'ignored_terminal'::text;   -- never resurrect
    return;
  end if;
  if v_order.state in ('paid','partially_refunded') then
    return query select v_order.id, 'already_paid'::text;
    return;
  end if;
  if p_provider = 'stripe' and (p_amount_minor is null or p_amount_minor <> v_order.amount_minor) then
    update public.shop_orders set needs_review = true, review_note = 'amount mismatch', external_tx_id = p_external_tx_id,
           provider_session_id = coalesce(provider_session_id, p_session_id), updated_at = now()
     where id = v_order.id;
    return query select v_order.id, 'amount_mismatch'::text;
    return;
  end if;

  update public.shop_orders
     set state = 'paid', external_tx_id = p_external_tx_id,
         provider_session_id = coalesce(provider_session_id, p_session_id),
         paid_at = coalesce(p_paid_at, now()), currency = coalesce(upper(p_currency), currency),
         shipping = coalesce(p_shipping, shipping), updated_at = now()
   where id = v_order.id;

  -- Stock: a live reservation is committed; otherwise take it now, or flag the order oversold.
  if v_order.stock_state = 'reserved' then
    update public.shop_orders set stock_state = 'committed', reserved_until = null where id = v_order.id;
  else
    update public.shop_items set stock_left = stock_left - v_order.quantity, updated_at = now()
     where id = v_item.id and stock_left >= v_order.quantity;
    if not found then
      update public.shop_orders set stock_state = 'oversold', fulfilment = 'hold', needs_review = true,
             review_note = 'oversold: paid after the reservation lapsed and nothing is left; refund'
       where id = v_order.id;
      return query select v_order.id, 'oversold'::text;
      return;
    end if;
    update public.shop_orders set stock_state = 'committed' where id = v_order.id;
  end if;

  if v_item.kind = 'goods' or v_item.lottery_mode = 'physical' then
    if coalesce(p_shipping, v_order.shipping) is null then
      update public.shop_orders set fulfilment = 'hold', needs_review = true, review_note = 'shipping address missing' where id = v_order.id;
    else
      update public.shop_orders set fulfilment = 'to_ship' where id = v_order.id;
    end if;
  end if;

  if v_item.kind = 'lottery' then
    perform public.shop_draw(v_order.id, v_item.id, p_user, v_order.quantity);
  end if;

  return query select v_order.id, 'paid'::text;
end; $$;

-- ---------------------------------------------------------------- refunds
-- full / revoke: the order is closed for good; digital prizes stop opening; an unshipped order is
-- cancelled (goods go back to stock; drawn prizes never go back to the box); a shipped order is
-- flagged. partial: flagged only.
create function public.apply_shop_refund(
  p_provider text, p_environment text, p_external_tx_id text, p_kind text, p_reason text)
returns table(order_id uuid, outcome text)
language plpgsql set search_path = public as $$
declare v_order public.shop_orders%rowtype; v_item public.shop_items%rowtype; v_state text;
begin
  if p_kind not in ('full','partial','revoke') then
    raise exception 'invalid_input: refund kind %', p_kind using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shoptx:' || p_provider || ':' || p_environment || ':' || p_external_tx_id, 0));
  select * into v_order from public.shop_orders o
   where o.provider = p_provider and o.environment = p_environment and o.external_tx_id = p_external_tx_id;
  if not found then
    return query select null::uuid, 'order_not_found'::text;   -- caller retries (out of order)
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || v_order.id, 0));
  select * into v_order from public.shop_orders where id = v_order.id for update;
  if v_order.state in ('refunded','revoked') then
    return query select v_order.id, 'already_terminal'::text;
    return;
  end if;
  if p_kind = 'partial' then
    update public.shop_orders set state = 'partially_refunded', needs_review = true,
           review_note = coalesce(p_reason, 'partial refund'), updated_at = now()
     where id = v_order.id;
    return query select v_order.id, 'partial_flagged'::text;
    return;
  end if;
  v_state := case p_kind when 'full' then 'refunded' else 'revoked' end;
  select * into v_item from public.shop_items where id = v_order.item_id for update;
  update public.lottery_draws set revoked_at = now() where lottery_draws.order_id = v_order.id and revoked_at is null;
  if v_order.fulfilment = 'shipped' then
    update public.shop_orders set needs_review = true, review_note = coalesce(p_reason, v_state) || ' after shipping' where id = v_order.id;
  elsif v_order.fulfilment in ('to_ship','hold') then
    update public.shop_orders set fulfilment = 'canceled' where id = v_order.id;
  end if;
  if v_item.kind = 'goods' and v_order.stock_state = 'committed' and v_order.fulfilment <> 'shipped' then
    update public.shop_items set stock_left = least(stock_total, stock_left + v_order.quantity), updated_at = now() where id = v_item.id;
    update public.shop_orders set stock_state = 'returned' where id = v_order.id;
  elsif v_order.stock_state = 'reserved' then
    perform public.shop_release_reservation(v_order.id);
  end if;
  update public.shop_orders set state = v_state, refunded_at = now(), updated_at = now() where id = v_order.id;
  return query select v_order.id, v_state;
end; $$;

-- ---------------------------------------------------------------- personal data
-- Shipping addresses are kept only while needed: erased 180 days after shipping or cancelling, and
-- at once when the account is deleted (unless the parcel has yet to go out).
create function public.purge_shop_shipping(p_after interval default interval '180 days')
returns int language plpgsql set search_path = public as $$
declare v_n int;
begin
  update public.shop_orders set shipping = null, shipping_purged_at = now(), updated_at = now()
   where shipping is not null
     and (fulfilment in ('shipped','canceled','none') and coalesce(shipped_at, refunded_at, paid_at, created_at) < now() - p_after
          or user_id is null and fulfilment in ('shipped','canceled','none')
          or state in ('failed','canceled') and created_at < now() - interval '1 day');
  get diagnostics v_n = row_count;
  return v_n;
end; $$;

create function public.account_deletion_purge_shipping()
returns trigger language plpgsql set search_path = public as $$
begin
  update public.shop_orders set shipping = null, shipping_purged_at = now(), updated_at = now()
   where user_id = NEW.user_id and shipping is not null and fulfilment not in ('to_ship','hold');
  return null;
end; $$;
create trigger account_deletion_purge_shipping after insert on public.account_deletions
  for each row execute function public.account_deletion_purge_shipping();

-- ---------------------------------------------------------------- CMS
-- Editors build items in draft. Publishing (admin) freezes price, kind, prizes and counts.
create function public.admin_save_shop_item(
  p_actor uuid, p_id uuid, p_slug text, p_kind text, p_lottery_mode text, p_title text, p_description text,
  p_notes text, p_cast uuid, p_product uuid, p_price int, p_shipping int, p_max_per_order int,
  p_ships_note text, p_sale_starts timestamptz, p_sale_ends timestamptz)
returns uuid language plpgsql set search_path = public as $$
declare v_item public.shop_items%rowtype; v_id uuid;
begin
  perform public.assert_staff(p_actor, array['editor']);
  if p_id is null then
    insert into public.shop_items(slug, kind, lottery_mode, title, description, notes, cast_id, product_id, price_jpy,
                                  shipping_jpy, max_per_order, ships_note, sale_starts_at, sale_ends_at, created_by)
    values (p_slug, p_kind, p_lottery_mode, p_title, coalesce(p_description, ''), coalesce(p_notes, ''), p_cast, p_product,
            p_price, coalesce(p_shipping, 0), coalesce(p_max_per_order, 5), coalesce(p_ships_note, ''), p_sale_starts, p_sale_ends, p_actor)
    returning id into v_id;
    perform public.audit(p_actor, 'shop.item_create', v_id::text, jsonb_build_object('kind', p_kind, 'mode', p_lottery_mode, 'price', p_price));
    return v_id;
  end if;
  select * into v_item from public.shop_items where id = p_id for update;
  if not found then raise exception 'not_found: shop item' using errcode = 'P0001'; end if;
  if v_item.status = 'draft' then
    update public.shop_items set slug = p_slug, kind = p_kind, lottery_mode = p_lottery_mode, title = p_title,
           description = coalesce(p_description, ''), notes = coalesce(p_notes, ''), cast_id = p_cast, product_id = p_product,
           price_jpy = p_price, shipping_jpy = coalesce(p_shipping, 0), max_per_order = coalesce(p_max_per_order, 5),
           ships_note = coalesce(p_ships_note, ''), sale_starts_at = p_sale_starts, sale_ends_at = p_sale_ends, updated_at = now()
     where id = p_id;
  else
    -- After publishing only the wording, the shipping note and the end of the sale change.
    if p_slug <> v_item.slug or p_kind <> v_item.kind or p_lottery_mode is distinct from v_item.lottery_mode
       or p_price <> v_item.price_jpy or coalesce(p_shipping, 0) <> v_item.shipping_jpy
       or p_cast is distinct from v_item.cast_id or p_product is distinct from v_item.product_id
       or coalesce(p_max_per_order, 5) <> v_item.max_per_order or p_sale_starts is distinct from v_item.sale_starts_at then
      raise exception 'conflict: published items keep price, kind and sale start' using errcode = 'P0001';
    end if;
    update public.shop_items set title = p_title, description = coalesce(p_description, ''), notes = coalesce(p_notes, ''),
           ships_note = coalesce(p_ships_note, ''), sale_ends_at = p_sale_ends, updated_at = now()
     where id = p_id;
  end if;
  perform public.audit(p_actor, 'shop.item_update', p_id::text, jsonb_build_object('status', v_item.status));
  return p_id;
end; $$;

create function public.admin_save_lottery_prize(
  p_actor uuid, p_id uuid, p_item uuid, p_position int, p_rank text, p_title text, p_description text,
  p_quantity int, p_bonus uuid)
returns uuid language plpgsql set search_path = public as $$
declare v_item public.shop_items%rowtype; v_id uuid;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_item from public.shop_items where id = p_item for update;
  if not found or v_item.kind <> 'lottery' then raise exception 'not_found: lottery' using errcode = 'P0001'; end if;
  if v_item.status <> 'draft' then
    raise exception 'conflict: prizes are fixed once the lottery is published' using errcode = 'P0001';
  end if;
  if v_item.lottery_mode = 'digital' then
    if p_bonus is null or not exists (select 1 from public.bonus_items b where b.id = p_bonus and b.product_id = v_item.product_id and b.lottery_only) then
      raise exception 'invalid_input: a digital prize is a lottery-only bonus of the lottery''s product' using errcode = 'P0001';
    end if;
  elsif p_bonus is not null then
    raise exception 'invalid_input: physical lotteries have no digital prizes' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into public.lottery_prizes(item_id, position, rank_label, title, description, quantity_total, quantity_left, bonus_id)
    values (p_item, p_position, p_rank, p_title, coalesce(p_description, ''), p_quantity, p_quantity, p_bonus)
    returning id into v_id;
  else
    update public.lottery_prizes set position = p_position, rank_label = p_rank, title = p_title,
           description = coalesce(p_description, ''), quantity_total = p_quantity, quantity_left = p_quantity,
           bonus_id = p_bonus, updated_at = now()
     where id = p_id and item_id = p_item
    returning id into v_id;
    if v_id is null then raise exception 'not_found: prize' using errcode = 'P0001'; end if;
  end if;
  perform public.audit(p_actor, 'shop.prize_save', v_id::text, jsonb_build_object('item', p_item, 'quantity', p_quantity));
  return v_id;
end; $$;

create function public.admin_delete_lottery_prize(p_actor uuid, p_id uuid)
returns void language plpgsql set search_path = public as $$
declare v_item uuid;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select lp.item_id into v_item from public.lottery_prizes lp join public.shop_items si on si.id = lp.item_id
   where lp.id = p_id and si.status = 'draft' for update of lp;
  if not found then raise exception 'conflict: only prizes of a draft lottery can be deleted' using errcode = 'P0001'; end if;
  delete from public.lottery_prizes where id = p_id;
  perform public.audit(p_actor, 'shop.prize_delete', p_id::text, jsonb_build_object('item', v_item));
end; $$;

-- Goods: add (or take away unsold) pieces. Lotteries: the box is fixed.
create function public.admin_adjust_shop_stock(p_actor uuid, p_item uuid, p_delta int, p_reason text)
returns int language plpgsql set search_path = public as $$
declare v_item public.shop_items%rowtype;
begin
  perform public.assert_staff(p_actor, array['editor']);
  if p_reason is null or char_length(trim(p_reason)) < 2 then
    raise exception 'invalid_input: reason required' using errcode = 'P0001';
  end if;
  select * into v_item from public.shop_items where id = p_item for update;
  if not found or v_item.kind <> 'goods' then raise exception 'not_found: goods item' using errcode = 'P0001'; end if;
  if v_item.stock_left + p_delta < 0 or v_item.stock_total + p_delta < 0 then
    raise exception 'conflict: cannot take away more than is unsold' using errcode = 'P0001';
  end if;
  update public.shop_items set stock_total = stock_total + p_delta, stock_left = stock_left + p_delta, updated_at = now() where id = p_item;
  perform public.audit(p_actor, 'shop.stock_adjust', p_item::text, jsonb_build_object('delta', p_delta, 'reason', p_reason));
  return v_item.stock_left + p_delta;
end; $$;

create function public.admin_publish_shop_item(p_actor uuid, p_item uuid)
returns void language plpgsql set search_path = public as $$
declare v_item public.shop_items%rowtype; v_sum bigint;
begin
  perform public.assert_staff(p_actor, array['admin']);
  select * into v_item from public.shop_items where id = p_item for update;
  if not found then raise exception 'not_found: shop item' using errcode = 'P0001'; end if;
  if v_item.status <> 'draft' then raise exception 'conflict: already published' using errcode = 'P0001'; end if;
  if v_item.image_url is null or not v_item.image_approved then
    raise exception 'not_ready: a reviewed image is required' using errcode = 'P0001';
  end if;
  if v_item.kind = 'goods' then
    if v_item.stock_total < 1 then raise exception 'not_ready: no stock' using errcode = 'P0001'; end if;
    if v_item.shipping_jpy = 0 and v_item.ships_note = '' then
      raise exception 'not_ready: shipping fee or shipping note required' using errcode = 'P0001';
    end if;
  else
    select coalesce(sum(quantity_total), 0) into v_sum from public.lottery_prizes where item_id = p_item;
    if v_sum < 1 then raise exception 'not_ready: a lottery needs prizes' using errcode = 'P0001'; end if;
    if v_item.notes = '' then raise exception 'not_ready: lottery rules (notes) required' using errcode = 'P0001'; end if;
    if v_item.lottery_mode = 'digital' and exists (
        select 1 from public.lottery_prizes lp left join public.bonus_items b on b.id = lp.bonus_id
         where lp.item_id = p_item and (b.id is null or not b.lottery_only or not b.approved or b.blocked
                                        or b.state <> 'ready' or b.product_id <> v_item.product_id)) then
      raise exception 'not_ready: every digital prize must be a reviewed lottery-only bonus' using errcode = 'P0001';
    end if;
    update public.shop_items set stock_total = v_sum, stock_left = v_sum where id = p_item;
  end if;
  update public.shop_items set status = 'published', published_by = p_actor, published_at = now(), updated_at = now() where id = p_item;
  perform public.audit(p_actor, 'shop.item_publish', p_item::text, jsonb_build_object('kind', v_item.kind, 'mode', v_item.lottery_mode));
end; $$;

-- Ends the sale now. Open checkouts may still complete (their stock is held).
create function public.admin_close_shop_item(p_actor uuid, p_item uuid)
returns void language plpgsql set search_path = public as $$
begin
  perform public.assert_staff(p_actor, array['editor']);
  update public.shop_items set status = 'closed', updated_at = now() where id = p_item and status = 'published';
  if not found then raise exception 'conflict: not on sale' using errcode = 'P0001'; end if;
  perform public.audit(p_actor, 'shop.item_close', p_item::text, '{}'::jsonb);
end; $$;

create function public.admin_set_shop_sku(p_actor uuid, p_item uuid, p_provider text, p_external_id text, p_environment text, p_draws int, p_active boolean)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.assert_staff(p_actor, array['admin']);
  insert into public.shop_skus(item_id, provider, external_id, environment, draws, active)
  values (p_item, p_provider, p_external_id, coalesce(p_environment, 'any'), coalesce(p_draws, 1), coalesce(p_active, true))
  on conflict (provider, external_id) do update set active = excluded.active
  returning id into v_id;
  if (select item_id from public.shop_skus where id = v_id) <> p_item then
    raise exception 'conflict: store product id belongs to another item' using errcode = 'P0001';
  end if;
  perform public.audit(p_actor, 'shop.sku_set', v_id::text, jsonb_build_object('item', p_item, 'provider', p_provider, 'draws', p_draws, 'active', p_active));
  return v_id;
end; $$;

-- Fulfilment (support / finance / admin).
create function public.admin_mark_shipped(p_actor uuid, p_order uuid, p_note text)
returns void language plpgsql set search_path = public as $$
declare v_order public.shop_orders%rowtype;
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || p_order, 0));
  select * into v_order from public.shop_orders where id = p_order for update;
  if not found then raise exception 'not_found: order' using errcode = 'P0001'; end if;
  if v_order.fulfilment <> 'to_ship' or v_order.state not in ('paid','partially_refunded') then
    raise exception 'conflict: not waiting for shipment' using errcode = 'P0001';
  end if;
  update public.shop_orders set fulfilment = 'shipped', shipped_at = now(), tracking_note = nullif(trim(coalesce(p_note, '')), ''),
         shipping = case when user_id is null then null else shipping end,
         shipping_purged_at = case when user_id is null then now() else shipping_purged_at end, updated_at = now()
   where id = p_order;
  perform public.audit(p_actor, 'shop.shipped', p_order::text, '{}'::jsonb);
end; $$;

create function public.admin_hold_shipment(p_actor uuid, p_order uuid, p_hold boolean, p_note text)
returns void language plpgsql set search_path = public as $$
declare v_order public.shop_orders%rowtype;
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || p_order, 0));
  select * into v_order from public.shop_orders where id = p_order for update;
  if not found then raise exception 'not_found: order' using errcode = 'P0001'; end if;
  if v_order.state not in ('paid','partially_refunded') or v_order.fulfilment not in ('to_ship','hold') then
    raise exception 'conflict: not waiting for shipment' using errcode = 'P0001';
  end if;
  if not p_hold and (v_order.shipping is null or v_order.stock_state = 'oversold') then
    raise exception 'conflict: no address or nothing to ship' using errcode = 'P0001';
  end if;
  update public.shop_orders set fulfilment = case when p_hold then 'hold' else 'to_ship' end,
         needs_review = p_hold, review_note = coalesce(nullif(trim(coalesce(p_note, '')), ''), review_note), updated_at = now()
   where id = p_order;
  perform public.audit(p_actor, case when p_hold then 'shop.hold' else 'shop.release_hold' end, p_order::text,
                       jsonb_build_object('note', p_note));
end; $$;

create function public.admin_set_bonus_lottery_only(p_actor uuid, p_bonus uuid, p_value boolean)
returns void language plpgsql set search_path = public as $$
begin
  perform public.assert_staff(p_actor, array['editor']);
  update public.bonus_items set lottery_only = p_value where id = p_bonus;
  if not found then raise exception 'not_found: bonus' using errcode = 'P0001'; end if;
  perform public.audit(p_actor, 'bonus.lottery_only', p_bonus::text, jsonb_build_object('value', p_value));
end; $$;

-- ---------------------------------------------------------------- privileges (service role only)
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on all functions in schema public to service_role;

-- Last-one prize (B38, ADR-0031 §12).
--
-- A lottery may have ONE extra prize ("ラストワン賞") that is not in the box: whoever draws the last
-- prize out of the box also gets it, on the same order, as one more draw. It does not count in the
-- box size (stock), the odds or the price. Off unless the editor marks a prize; prizes are fixed at
-- publish like every other prize. Whether it is allowed (景品表示法) is the operator's check (B38).
--
--   * Only shop_draw() hands it out, and shop_draw() runs only inside apply_verified_shop_payment()
--     (holding the order lock and the box lock), so exactly one order gets it, and only once.
--   * A refund revokes it with the order's other draws; it never goes back (like every prize).
--   * If the sale ends before the box is empty, nobody gets it (stated in the terms).

alter table public.lottery_prizes add column last_one boolean not null default false;
alter table public.lottery_prizes add constraint lottery_prizes_last_one_single
  check (not last_one or quantity_total = 1);
create unique index lottery_prizes_one_last_one on public.lottery_prizes(item_id) where last_one;

-- The last-one prize is one draw on top of the order's quantity (max_per_order <= 50).
alter table public.lottery_draws drop constraint lottery_draws_seq_check;
alter table public.lottery_draws add constraint lottery_draws_seq_check check (seq between 1 and 51);

-- Draws p_count prizes for an order from the box, weighted by what is left, then the last-one prize
-- if this order emptied the box. Caller holds the order lock (apply_verified_shop_payment only).
create or replace function public.shop_draw(p_order uuid, p_item uuid, p_user uuid, p_count int)
returns void language plpgsql set search_path = public as $$
declare
  v_total bigint; v_pick bigint; v_acc bigint; v_prize record; v_chosen uuid; v_bonus uuid;
  v_seq int := coalesce((select max(seq) from public.lottery_draws where order_id = p_order), 0);
  v_last record;
begin
  -- Lock the box (all prizes, in a fixed order) for the whole draw.
  perform 1 from public.lottery_prizes where item_id = p_item order by position for update;
  for i in 1..p_count loop
    select coalesce(sum(quantity_left), 0) into v_total from public.lottery_prizes where item_id = p_item and not last_one;
    if v_total <= 0 then
      raise exception 'internal: lottery box is empty' using errcode = 'P0001';
    end if;
    v_pick := public.shop_random_below(v_total);
    v_acc := 0; v_chosen := null;
    for v_prize in select id, quantity_left, bonus_id from public.lottery_prizes
                    where item_id = p_item and quantity_left > 0 and not last_one order by position loop
      v_acc := v_acc + v_prize.quantity_left;
      if v_pick < v_acc then v_chosen := v_prize.id; v_bonus := v_prize.bonus_id; exit; end if;
    end loop;
    perform public.shop_hand_out(p_order, p_user, v_chosen, v_bonus, v_seq + 1);
    v_seq := v_seq + 1;
  end loop;

  -- This order took the last prize out of the box: it also gets the last-one prize.
  if not exists (select 1 from public.lottery_prizes where item_id = p_item and not last_one and quantity_left > 0) then
    select id, bonus_id into v_last from public.lottery_prizes where item_id = p_item and last_one and quantity_left > 0;
    if found then
      perform public.shop_hand_out(p_order, p_user, v_last.id, v_last.bonus_id, v_seq + 1);
    end if;
  end if;
end; $$;

-- One prize out of the box onto an order. Internal step of shop_draw() only.
create function public.shop_hand_out(p_order uuid, p_user uuid, p_prize uuid, p_bonus uuid, p_seq int)
returns void language plpgsql set search_path = public as $$
begin
  update public.lottery_prizes set quantity_left = quantity_left - 1, updated_at = now() where id = p_prize;
  insert into public.lottery_draws(order_id, seq, prize_id, user_id) values (p_order, p_seq, p_prize, p_user);
  if p_bonus is not null then
    -- Handed out: from now on it can only be blocked, not deleted.
    update public.bonus_items set released_at = now() where id = p_bonus and released_at is null and approved and not blocked;
  end if;
end; $$;

drop function public.admin_save_lottery_prize(uuid, uuid, uuid, int, text, text, text, int, uuid);
create function public.admin_save_lottery_prize(
  p_actor uuid, p_id uuid, p_item uuid, p_position int, p_rank text, p_title text, p_description text,
  p_quantity int, p_bonus uuid, p_last_one boolean default false)
returns uuid language plpgsql set search_path = public as $$
declare v_item public.shop_items%rowtype; v_id uuid; v_last boolean := coalesce(p_last_one, false);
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
  if v_last then
    if p_quantity <> 1 then
      raise exception 'invalid_input: the last-one prize is a single prize' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.lottery_prizes where item_id = p_item and last_one and id is distinct from p_id) then
      raise exception 'conflict: this lottery already has a last-one prize' using errcode = 'P0001';
    end if;
  end if;
  if p_id is null then
    insert into public.lottery_prizes(item_id, position, rank_label, title, description, quantity_total, quantity_left, bonus_id, last_one)
    values (p_item, p_position, p_rank, p_title, coalesce(p_description, ''), p_quantity, p_quantity, p_bonus, v_last)
    returning id into v_id;
  else
    update public.lottery_prizes set position = p_position, rank_label = p_rank, title = p_title,
           description = coalesce(p_description, ''), quantity_total = p_quantity, quantity_left = p_quantity,
           bonus_id = p_bonus, last_one = v_last, updated_at = now()
     where id = p_id and item_id = p_item
    returning id into v_id;
    if v_id is null then raise exception 'not_found: prize' using errcode = 'P0001'; end if;
  end if;
  perform public.audit(p_actor, 'shop.prize_save', v_id::text, jsonb_build_object('item', p_item, 'quantity', p_quantity, 'lastOne', v_last));
  return v_id;
end; $$;

-- Same as before, except the box (stock) is the prizes without the last-one prize.
create or replace function public.admin_publish_shop_item(p_actor uuid, p_item uuid)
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
    select coalesce(sum(quantity_total), 0) into v_sum from public.lottery_prizes where item_id = p_item and not last_one;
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

revoke all on function public.shop_draw(uuid, uuid, uuid, int) from public, anon, authenticated;
revoke all on function public.shop_hand_out(uuid, uuid, uuid, uuid, int) from public, anon, authenticated;
revoke all on function public.admin_save_lottery_prize(uuid, uuid, uuid, int, text, text, text, int, uuid, boolean) from public, anon, authenticated;
revoke all on function public.admin_publish_shop_item(uuid, uuid) from public, anon, authenticated;

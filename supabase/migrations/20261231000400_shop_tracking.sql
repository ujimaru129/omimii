-- Shipment tracking (ADR-0031 §7, open-questions B40). When marking an order shipped, support /
-- finance records the carrier and the tracking number; the buyer's order shows them with a link to
-- the carrier's tracking page (built by the app from a fixed list, never a URL typed by staff).
-- The tracking number can be corrected after shipping (audited). tracking_note stays internal.

alter table public.shop_orders add column carrier text
  check (carrier is null or carrier in ('yamato','sagawa','japanpost','other'));
alter table public.shop_orders add column tracking_number text
  check (tracking_number is null or tracking_number ~ '^[0-9A-Za-z-]{4,40}$');
alter table public.shop_orders add constraint shop_orders_tracking_carrier
  check (tracking_number is null or carrier is not null);

drop function public.admin_mark_shipped(uuid, uuid, text);

create function public.admin_mark_shipped(p_actor uuid, p_order uuid, p_note text, p_carrier text default null, p_tracking text default null)
returns void language plpgsql set search_path = public as $$
declare v_order public.shop_orders%rowtype; v_tracking text := nullif(replace(trim(coalesce(p_tracking, '')), ' ', ''), '');
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  if v_tracking is not null and p_carrier is null then
    raise exception 'invalid_input: a tracking number needs its carrier' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || p_order, 0));
  select * into v_order from public.shop_orders where id = p_order for update;
  if not found then raise exception 'not_found: order' using errcode = 'P0001'; end if;
  if v_order.fulfilment <> 'to_ship' or v_order.state not in ('paid','partially_refunded') then
    raise exception 'conflict: not waiting for shipment' using errcode = 'P0001';
  end if;
  update public.shop_orders set fulfilment = 'shipped', shipped_at = now(), tracking_note = nullif(trim(coalesce(p_note, '')), ''),
         carrier = p_carrier, tracking_number = v_tracking,
         shipping = case when user_id is null then null else shipping end,
         shipping_purged_at = case when user_id is null then now() else shipping_purged_at end, updated_at = now()
   where id = p_order;
  perform public.audit(p_actor, 'shop.shipped', p_order::text, jsonb_build_object('carrier', p_carrier, 'tracking', v_tracking));
end; $$;

-- Corrects the carrier / tracking number of a shipped order (typo, re-sent parcel).
create function public.admin_set_tracking(p_actor uuid, p_order uuid, p_carrier text, p_tracking text)
returns void language plpgsql set search_path = public as $$
declare v_order public.shop_orders%rowtype; v_tracking text := nullif(replace(trim(coalesce(p_tracking, '')), ' ', ''), '');
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  if v_tracking is not null and p_carrier is null then
    raise exception 'invalid_input: a tracking number needs its carrier' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || p_order, 0));
  select * into v_order from public.shop_orders where id = p_order for update;
  if not found then raise exception 'not_found: order' using errcode = 'P0001'; end if;
  if v_order.fulfilment <> 'shipped' then
    raise exception 'conflict: not shipped' using errcode = 'P0001';
  end if;
  update public.shop_orders set carrier = p_carrier, tracking_number = v_tracking, updated_at = now() where id = p_order;
  perform public.audit(p_actor, 'shop.tracking', p_order::text,
                       jsonb_build_object('carrier', p_carrier, 'tracking', v_tracking, 'previous', v_order.tracking_number));
end; $$;

revoke execute on function public.admin_mark_shipped(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke execute on function public.admin_set_tracking(uuid, uuid, text, text) from public, anon, authenticated;

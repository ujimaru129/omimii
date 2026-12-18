-- Card-only products (ADR-0040 §10). A product can be sold only through download cards: it is never on
-- sale in the store (no listing, no checkout, no gift, no new-release push), its page is shown only to
-- people who own it, and it needs no store SKUs to publish. The setting can be switched both ways at any
-- time; owners keep their access either way (access is the grant / order, never this flag).

alter table public.products add column card_only boolean not null default false;

-- On sale = can be bought in the store. Card-only products never are (checkout, gifts and new-release
-- pushes all ask this function). Same as 20261224000100_photobook_only.sql plus the card_only check.
create or replace function public.product_on_sale(p_product uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.products p join public.casts c on c.id = p.cast_id
     where p.id = p_product and p.status = 'published' and c.published and not p.card_only
       and (p.sale_starts_at is null or p.sale_starts_at <= now())
       and (p.sale_end_at is null or p.sale_end_at > now())
       and public.cast_sales_permitted(p.cast_id)
       and (p.kind not in ('premium','photobook') or public.photo_rights_active(p.id)));
$$;

-- Publish rules. The store rules are unchanged (renamed); a card-only product skips the store SKUs and
-- the "frozen by the first SKU" rule (it is frozen when published instead, below).
alter function public.publish_blockers(uuid, text) rename to publish_blockers_store;

create function public.publish_blockers(p_product uuid, p_environment text)
returns setof text language plpgsql stable set search_path = public as $$
begin
  if exists (select 1 from public.products where id = p_product and card_only) then
    return query select b from public.publish_blockers_store(p_product, p_environment) b
                  where b not like 'sku_inactive_%' and b <> 'composition_not_frozen';
    return;
  end if;
  return query select b from public.publish_blockers_store(p_product, p_environment) b;
end; $$;

-- What a card gives must not change after release: a card-only product is frozen when it is published
-- (a store product is frozen by its first SKU, which every store product has before publishing).
create function public.products_card_only_freeze() returns trigger
language plpgsql set search_path = public as $$
begin
  if NEW.card_only and NEW.status in ('published','delisted') and NEW.composition_frozen_at is null then
    NEW.composition_frozen_at := now();
  end if;
  return NEW;
end; $$;
create trigger products_card_only_freeze before insert or update on public.products
  for each row execute function public.products_card_only_freeze();

-- Switch a product between store + cards and cards only (editor). Turning a published product back
-- into a store product needs the store rules met (SKUs for every store), as publishing would.
create function public.admin_set_card_only(
  p_actor uuid, p_product uuid, p_environment text, p_card_only boolean, p_expected_version int)
returns int language plpgsql set search_path = public as $$
declare v_p public.products%rowtype; v_blockers text[];
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_p from public.products where id = p_product for update;
  if not found then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  if v_p.version <> p_expected_version then
    raise exception 'version_conflict: current %', v_p.version using errcode = 'P0001';
  end if;
  if v_p.card_only = p_card_only then return v_p.version; end if;
  if not p_card_only and v_p.status = 'published' then
    select array_agg(b) into v_blockers from public.publish_blockers_store(p_product, p_environment) b;
    if v_blockers is not null and cardinality(v_blockers) > 0 then
      raise exception 'publish_blocked: %', array_to_string(v_blockers, ',') using errcode = 'P0001';
    end if;
  end if;
  update public.products set card_only = p_card_only, version = version + 1, updated_at = now()
   where id = p_product returning version into v_p.version;
  perform public.audit(p_actor, 'product.card_only', p_product::text,
    jsonb_build_object('card_only', p_card_only, 'status', v_p.status));
  return v_p.version;
end; $$;

revoke execute on function public.product_on_sale(uuid) from public, anon, authenticated;
revoke execute on function public.publish_blockers_store(uuid, text) from public, anon, authenticated;
revoke execute on function public.publish_blockers(uuid, text) from public, anon, authenticated;
revoke execute on function public.products_card_only_freeze() from public, anon, authenticated;
revoke execute on function public.admin_set_card_only(uuid, uuid, text, boolean, int) from public, anon, authenticated;

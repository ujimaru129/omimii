-- DEV/TEST SEED ONLY. Fictional, anonymous casts. Audio objects referenced here are synthetic test
-- tones produced by jobs/transcode (no real voices). Images are placeholders. Prices are test
-- values; store SKU ids are placeholders that do not exist in any store. No orders or purchases are
-- seeded: purchase success is never faked. IDs are deterministic (md5-derived) for tests.

-- md5-derived id with RFC 9562 version 4 / variant bits so API UUID validation accepts it.
create function pg_temp.sid(t text) returns uuid language sql immutable as $$
  select overlay(overlay(md5(t) placing '4' from 13) placing '8' from 17)::uuid
$$;

insert into public.agencies(id, name) values (pg_temp.sid('agency-test'), 'テスト事務所（架空）');

-- 5 casts
insert into public.casts(id, slug, name, bio, image_url, image_approved, published)
select pg_temp.sid('cast-' || i),
       'test-cast-' || lpad(i::text, 2, '0'),
       'テストキャスト' || lpad(i::text, 2, '0'),
       '開発用の架空キャストです。実在の人物とは関係ありません。',
       'https://placehold.co/800x800/211F2C/F4F1FA.png?text=CAST+' || i,
       true, true
  from generate_series(1, 5) i;

insert into public.cast_contracts(id, cast_id, agency_id, adult_verified, starts_at, ends_at, continuing_access, terms_ref, royalty_bps)
select pg_temp.sid('contract-' || i), pg_temp.sid('cast-' || i), pg_temp.sid('agency-test'), true,
       '2026-01-01T00:00:00+09', null, true, 'TEST-ONLY-NOT-A-CONTRACT', 2000
  from generate_series(1, 5) i;

-- 5 tracks per cast (25), each an independent ~10 minute scene.
with themes(n, theme, tags) as (values
  (1, '帰宅', array['会話','環境音']),
  (2, '膝枕耳かき', array['耳かき','ASMR']),
  (3, '髪ケア', array['ブラッシング','ASMR']),
  (4, '耳元会話', array['ささやき','会話']),
  (5, '添い寝', array['寝息','睡眠'])
)
insert into public.tracks(id, cast_id, title, description, duration_ms, tags, artwork_url, artwork_approved, status)
select pg_temp.sid('track-' || c || '-' || th.n), pg_temp.sid('cast-' || c),
       th.theme || '（テスト' || lpad(c::text, 2, '0') || '）',
       '合成テストトーンによる開発用トラック。',
       600000, th.tags,
       'https://placehold.co/1024x1024/14131C/D9C4F1.png?text=' || c || '-' || th.n,
       true, 'published'
  from generate_series(1, 5) c cross join themes th;

-- Assets: delivery (private) + independent preview (public). Synthetic tones only.
insert into public.assets(id, track_id, kind, bucket, object_key, version, duration_ms, bytes, codec, channels, sample_rate, state, qc_passed)
select pg_temp.sid('asset-d-' || c || '-' || n), pg_temp.sid('track-' || c || '-' || n), 'delivery', 'private',
       'delivery/' || pg_temp.sid('track-' || c || '-' || n) || '/v1/test-tone-600s.m4a', 1, 600000, 19200000, 'aac', 2, 48000, 'ready', true
  from generate_series(1, 5) c cross join generate_series(1, 5) n;
insert into public.assets(id, track_id, kind, bucket, object_key, version, duration_ms, bytes, codec, channels, sample_rate, state, qc_passed)
select pg_temp.sid('asset-p-' || c || '-' || n), pg_temp.sid('track-' || c || '-' || n), 'preview', 'public',
       'previews/' || pg_temp.sid('track-' || c || '-' || n) || '/v1/test-tone-60s.m4a', 1, 60000, 1920000, 'aac', 2, 48000, 'ready', true
  from generate_series(1, 5) c cross join generate_series(1, 5) n;

-- 25 SHORT products (one track each) + 5 STORY sets (5 tracks each).
insert into public.products(id, slug, title, cast_id, kind, price_jpy, status, published_at)
select pg_temp.sid('product-short-' || c || '-' || n), 'short-' || c || '-' || n,
       t.title, pg_temp.sid('cast-' || c), 'short', 480, 'draft', null
  from generate_series(1, 5) c cross join generate_series(1, 5) n
  join public.tracks t on t.id = pg_temp.sid('track-' || c || '-' || n);
insert into public.product_tracks(product_id, track_id, position)
select pg_temp.sid('product-short-' || c || '-' || n), pg_temp.sid('track-' || c || '-' || n), 1
  from generate_series(1, 5) c cross join generate_series(1, 5) n;

insert into public.products(id, slug, title, cast_id, kind, price_jpy, status)
select pg_temp.sid('product-story-' || c), 'story-' || c, 'テストセット' || lpad(c::text, 2, '0') || '（10分×5）',
       pg_temp.sid('cast-' || c), 'story', 1650, 'draft'
  from generate_series(1, 5) c;
insert into public.product_tracks(product_id, track_id, position)
select pg_temp.sid('product-story-' || c), pg_temp.sid('track-' || c || '-' || n), n
  from generate_series(1, 5) c cross join generate_series(1, 5) n;

-- SKUs (creating them freezes composition). Placeholder ids; real ids come from store consoles.
insert into public.skus(product_id, provider, external_id, environment, active)
select p.id, prov, 'jp.example.audio.' || replace(p.slug, '-', '_'), 'any', true
  from public.products p cross join unnest(array['apple','google']) prov;
insert into public.skus(product_id, provider, external_id, environment, active)
select p.id, 'stripe', 'price_test_placeholder_' || replace(p.slug, '-', '_'), 'sandbox', true
  from public.products p;

-- Mark seed products published. Every publish gate is satisfied by the rows above
-- (verified by packages/server/test/publish.test.ts); production data must go through publish_product().
update public.products set status = 'published', published_at = now();

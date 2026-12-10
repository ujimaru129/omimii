-- DEV/TEST SEED ONLY. Fictional, anonymous casts. Audio objects referenced here are synthetic test
-- tones produced by jobs/transcode (no real voices). Images are placeholders. Prices are test
-- values; store SKU ids are placeholders that do not exist in any store. No orders or purchases are
-- seeded: purchase success is never faked. IDs are deterministic (md5-derived) for tests.

insert into public.agencies(id, name) values (md5('agency-test')::uuid, 'テスト事務所（架空）');

-- 5 casts
insert into public.casts(id, slug, name, bio, image_url, image_approved, published)
select md5('cast-' || i)::uuid,
       'test-cast-' || lpad(i::text, 2, '0'),
       'テストキャスト' || lpad(i::text, 2, '0'),
       '開発用の架空キャストです。実在の人物とは関係ありません。',
       'https://placehold.co/800x800/211F2C/F4F1FA.png?text=CAST+' || i,
       true, true
  from generate_series(1, 5) i;

insert into public.cast_contracts(id, cast_id, agency_id, adult_verified, starts_at, ends_at, continuing_access, terms_ref, royalty_bps)
select md5('contract-' || i)::uuid, md5('cast-' || i)::uuid, md5('agency-test')::uuid, true,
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
select md5('track-' || c || '-' || th.n)::uuid, md5('cast-' || c)::uuid,
       th.theme || '（テスト' || lpad(c::text, 2, '0') || '）',
       '合成テストトーンによる開発用トラック。',
       600000, th.tags,
       'https://placehold.co/1024x1024/14131C/D9C4F1.png?text=' || c || '-' || th.n,
       true, 'published'
  from generate_series(1, 5) c cross join themes th;

-- Assets: delivery (private) + independent preview (public). Synthetic tones only.
insert into public.assets(id, track_id, kind, bucket, object_key, version, duration_ms, bytes, codec, channels, sample_rate, state, qc_passed)
select md5('asset-d-' || c || '-' || n)::uuid, md5('track-' || c || '-' || n)::uuid, 'delivery', 'private',
       'delivery/' || md5('track-' || c || '-' || n)::uuid || '/v1/test-tone-600s.m4a', 1, 600000, 19200000, 'aac', 2, 48000, 'ready', true
  from generate_series(1, 5) c cross join generate_series(1, 5) n;
insert into public.assets(id, track_id, kind, bucket, object_key, version, duration_ms, bytes, codec, channels, sample_rate, state, qc_passed)
select md5('asset-p-' || c || '-' || n)::uuid, md5('track-' || c || '-' || n)::uuid, 'preview', 'public',
       'previews/' || md5('track-' || c || '-' || n)::uuid || '/v1/test-tone-60s.m4a', 1, 60000, 1920000, 'aac', 2, 48000, 'ready', true
  from generate_series(1, 5) c cross join generate_series(1, 5) n;

-- 25 SHORT products (one track each) + 5 STORY sets (5 tracks each).
insert into public.products(id, slug, title, cast_id, kind, price_jpy, status, published_at)
select md5('product-short-' || c || '-' || n)::uuid, 'short-' || c || '-' || n,
       t.title, md5('cast-' || c)::uuid, 'short', 480, 'draft', null
  from generate_series(1, 5) c cross join generate_series(1, 5) n
  join public.tracks t on t.id = md5('track-' || c || '-' || n)::uuid;
insert into public.product_tracks(product_id, track_id, position)
select md5('product-short-' || c || '-' || n)::uuid, md5('track-' || c || '-' || n)::uuid, 1
  from generate_series(1, 5) c cross join generate_series(1, 5) n;

insert into public.products(id, slug, title, cast_id, kind, price_jpy, status)
select md5('product-story-' || c)::uuid, 'story-' || c, 'テストセット' || lpad(c::text, 2, '0') || '（10分×5）',
       md5('cast-' || c)::uuid, 'story', 1650, 'draft'
  from generate_series(1, 5) c;
insert into public.product_tracks(product_id, track_id, position)
select md5('product-story-' || c)::uuid, md5('track-' || c || '-' || n)::uuid, n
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

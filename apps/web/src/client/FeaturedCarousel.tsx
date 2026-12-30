"use client";
import { type CatalogItem, itemLengthLabel, KIND_LABEL } from "@mimii/domain";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { Art } from "../components";
import { Icon } from "../icons";
import { Ja } from "./Ja";

/** How long the old background stays under the new one while it fades in (the CSS animation is 900ms). */
const BG_FADE_MS = 950;

type Bg = { n: number; id: string; url: string | null; seed: string };
let bgSeq = 0;

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Home top (ADR-0046 §2, "glass layers"): the newest works as a carousel. The cover in the middle is
 * large, the ones before and after step back (smaller, fainter). It moves with a swipe (scroll snap), the
 * ‹ › buttons, or the arrow keys on a focused cover. Under it a glass card about the middle work, and
 * behind the page top that work's cover, blurred and darkened, which fades to the next one as it moves.
 */
export function FeaturedCarousel({ items }: { items: CatalogItem[] }) {
  const track = useRef<HTMLUListElement | null>(null);
  const [active, setActive] = useState(0);
  const cur = items[active] ?? items[0];

  // The middle card: the one whose centre is nearest the track's centre (checked once per frame while scrolling).
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const mid = el.scrollLeft + el.clientWidth / 2;
      let best = 0;
      let dist = Infinity;
      Array.from(el.children).forEach((c, i) => {
        const li = c as HTMLElement;
        const d = Math.abs(li.offsetLeft + li.offsetWidth / 2 - mid);
        if (d < dist) { dist = d; best = i; }
      });
      setActive(best);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(measure); };
    el.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      el.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  const goTo = useCallback((i: number, focus = false) => {
    const el = track.current;
    const li = el?.children[i] as HTMLElement | undefined;
    if (!el || !li) return;
    el.scrollTo({ left: li.offsetLeft + li.offsetWidth / 2 - el.clientWidth / 2, behavior: reducedMotion() ? "auto" : "smooth" });
    setActive(i);
    if (focus) li.querySelector("a")?.focus({ preventScroll: true });
  }, []);

  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const i = active + (e.key === "ArrowRight" ? 1 : -1);
    if (i < 0 || i >= items.length) return;
    e.preventDefault();
    goTo(i, true);
  };

  // Background crossfade: the new cover fades in over the old one, which is removed once covered.
  const [bgs, setBgs] = useState<Bg[]>(() => (cur ? [{ n: ++bgSeq, id: cur.id, url: cur.artworkUrl, seed: cur.title }] : []));
  useEffect(() => {
    if (!cur) return;
    setBgs((ls) => (ls.at(-1)?.id === cur.id ? ls : [...ls.slice(-1), { n: ++bgSeq, id: cur.id, url: cur.artworkUrl, seed: cur.title }]));
  }, [cur]);
  useEffect(() => {
    if (bgs.length < 2) return;
    const t = setTimeout(() => setBgs((ls) => ls.slice(-1)), BG_FADE_MS);
    return () => clearTimeout(t);
  }, [bgs]);

  if (!cur) return null;
  return (
    <>
      <div className="home-bg" aria-hidden="true">
        {bgs.map((b) => (
          <div key={b.n} className="home-bg-layer">
            <Art src={b.url} alt="" seed={b.seed} />
          </div>
        ))}
      </div>
      <section className="fc" aria-roledescription="カルーセル" aria-label="おすすめの作品">
        <ul className="fc-track" ref={track} onKeyDown={onKey}>
          {items.map((p, i) => (
            <li key={p.id} className={`fc-item${i === active ? " on" : ""}`} aria-roledescription="スライド" aria-label={`${i + 1} / ${items.length}`}>
              <a className={`fc-card press${p.kind === "photobook" ? " fc-tall" : ""}`} href={`/products/${p.slug}`} onFocus={() => { if (i !== active) goTo(i); }}>
                <Art src={p.artworkUrl} alt={p.title} seed={p.title} />
              </a>
            </li>
          ))}
        </ul>
        {items.length > 1 ? (
          <>
            <button type="button" className="fc-nav prev press" aria-label="前の作品" disabled={active === 0} onClick={() => goTo(active - 1)}><Icon name="left" size={20} /></button>
            <button type="button" className="fc-nav next press" aria-label="次の作品" disabled={active >= items.length - 1} onClick={() => goTo(active + 1)}><Icon name="right" size={20} /></button>
          </>
        ) : null}
        <div className="fc-info glass">
          <p className="fc-eyebrow">{`今夜のおすすめ・${KIND_LABEL[cur.kind]}`}</p>
          <h2 className="fc-title"><Ja>{cur.title}</Ja></h2>
          <p className="fc-meta">{`${cur.cast.name} ・ ${itemLengthLabel(cur)}`}</p>
          <div className="fc-actions">
            <a className="btn light press" href={`/products/${cur.slug}`}><Icon name="play" size={16} />作品を見る</a>
            <a className="btn ghost press" href={`/casts/${cur.cast.slug}`}>キャスト</a>
          </div>
        </div>
      </section>
    </>
  );
}

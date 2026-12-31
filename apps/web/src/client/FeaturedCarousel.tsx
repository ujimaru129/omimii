"use client";
import { type CatalogItem, itemLengthLabel, KIND_LABEL } from "@mimii/domain";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { Art } from "../components";
import { Ja } from "./Ja";

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 「新作 ・ シングル 12分」: the kind and length of a featured work (ADR-0048 §5). */
function kindLine(p: CatalogItem, isNew: boolean): string {
  const what = p.kind === "premium" ? KIND_LABEL.premium : `${KIND_LABEL[p.kind]} ${itemLengthLabel(p)}`;
  return isNew ? `新作 ・ ${what}` : what;
}

/**
 * Home top (ADR-0048 §5): the newest works one at a time, the artwork the full width of a phone (as on
 * Apple Music) with the kind, title and cast under it; on a PC the square and the text side by side.
 * It moves with a swipe (scroll snap), the dots under it, or the arrow keys on a focused work.
 * `fresh`: ids of works published recently (「新作」).
 */
export function FeaturedCarousel({ items, fresh = [] }: { items: CatalogItem[]; fresh?: string[] }) {
  const track = useRef<HTMLUListElement | null>(null);
  const [active, setActive] = useState(0);

  // The shown slide: the one nearest the track's left edge (checked once per frame while scrolling).
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const w = el.clientWidth || 1;
      setActive(Math.max(0, Math.min(items.length - 1, Math.round(el.scrollLeft / w))));
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(measure); };
    el.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      el.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [items.length]);

  const goTo = useCallback((i: number, focus = false) => {
    const el = track.current;
    const li = el?.children[i] as HTMLElement | undefined;
    if (!el || !li) return;
    el.scrollTo({ left: li.offsetLeft - el.offsetLeft, behavior: reducedMotion() ? "auto" : "smooth" });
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

  if (!items.length) return null;
  return (
    <section className="home-feature" aria-roledescription="カルーセル" aria-label="新しい作品">
      <ul className="hf-track" ref={track} onKeyDown={onKey}>
        {items.map((p, i) => (
          <li key={p.id} className="hf-item" aria-roledescription="スライド" aria-label={`${i + 1} / ${items.length}`}>
            <a className="hf-card" href={`/products/${p.slug}`} onFocus={() => { if (i !== active) goTo(i); }}>
              <div className={p.kind === "photobook" || p.kind === "premium" ? "hf-art tall" : "hf-art"}>
                <Art src={p.artworkUrl} alt="" seed={p.title} />
              </div>
              <div className="hf-text">
                <span className="hf-kind">{kindLine(p, fresh.includes(p.id))}</span>
                <h2 className="hf-title"><Ja>{p.title}</Ja></h2>
                <span className="hf-cast">{p.cast.name}</span>
              </div>
            </a>
          </li>
        ))}
      </ul>
      {items.length > 1 ? (
        <div className="hf-dots">
          {items.map((p, i) => (
            <button key={p.id} type="button" aria-label={`${i + 1}番目の作品（${p.title}）`} aria-current={i === active ? "true" : undefined} onClick={() => goTo(i)} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

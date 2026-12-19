"use client";
import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";

/**
 * Switches between views of one page (UI review M54 / M71): an underlined tab row, so it never looks like the
 * filter chips below it. Arrow keys move between tabs. The chosen view is kept in the URL (?tab=) by the caller.
 */
export function Tabs<K extends string>({ label, items, value, onChange, children }: {
  label: string;
  items: { key: K; label: ReactNode }[];
  value: K;
  onChange: (k: K) => void;
  children: ReactNode;
}) {
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (i + d + items.length) % items.length;
    const next = items[n];
    if (!next) return;
    onChange(next.key);
    refs.current[n]?.focus();
  };
  return (
    <>
      <div className="adm-tabs" role="tablist" aria-label={label}>
        {items.map((t, i) => (
          <button key={t.key} ref={(el) => { refs.current[i] = el; }} type="button" role="tab" id={`${id}-${t.key}`} aria-controls={`${id}-panel`}
            aria-selected={value === t.key} tabIndex={value === t.key ? 0 : -1} onClick={() => onChange(t.key)} onKeyDown={(e) => onKey(e, i)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${value}`} className="adm-tabpanel">{children}</div>
    </>
  );
}

/** Keeps ?tab= in the address without reloading (so a shared or reloaded link opens the same view). */
export function setTabParam(key: string, defaultKey: string, drop: string[] = []) {
  const url = new URL(window.location.href);
  if (key === defaultKey) url.searchParams.delete("tab");
  else url.searchParams.set("tab", key);
  for (const k of drop) url.searchParams.delete(k);
  window.history.replaceState(null, "", url);
}

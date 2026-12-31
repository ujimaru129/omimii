/**
 * The operator's other app and site (ADR-0048 §6), at the bottom of Home and in Me: the icon, the name,
 * a short note and 「開く」. The links come from NEXT_PUBLIC_MARUMIE_CAMERA_URL / _MAGAZINE_URL; a row
 * whose URL is empty is not shown (nothing at all when both are empty). They open in a new tab.
 */
const APPS = [
  { key: "camera", name: "MARUMIE CAMERA", note: "カメラアプリ", icon: "/marumie-camera.png", url: () => process.env.NEXT_PUBLIC_MARUMIE_CAMERA_URL },
  { key: "magazine", name: "MARUMIE MAGAZINE", note: "ウェブマガジン", icon: "/marumie-magazine.png", url: () => process.env.NEXT_PUBLIC_MARUMIE_MAGAZINE_URL },
] as const;

function safeUrl(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function marumieLinks() {
  return APPS.flatMap((a) => {
    const href = safeUrl(a.url());
    return href ? [{ key: a.key, name: a.name, note: a.note, icon: a.icon, href }] : [];
  });
}

/** The rows only (Me puts them under its own group label); `label` names the list. */
export function MarumieList({ label }: { label: string }) {
  const links = marumieLinks();
  if (!links.length) return null;
  return (
    <ul className="marumie-list" aria-label={label}>
      {links.map((l) => (
        <li key={l.key}>
          <a className="marumie-row" href={l.href} target="_blank" rel="noopener noreferrer">
            <img src={l.icon} alt="" width={56} height={56} />
            <span className="mm-text">
              <span className="mm-name">{l.name}</span>
              <span className="mm-note">{l.note}</span>
            </span>
            <span className="mm-open" aria-hidden="true">開く</span>
            <span className="visually-hidden">（新しいタブで開きます）</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Home: 「MARUMIE のアプリとサイト」 */
export function MarumieSection() {
  if (!marumieLinks().length) return null;
  return (
    <section className="section marumie" aria-labelledby="marumie">
      <h2 id="marumie">MARUMIE のアプリとサイト</h2>
      <MarumieList label="MARUMIE のアプリとサイト" />
    </section>
  );
}

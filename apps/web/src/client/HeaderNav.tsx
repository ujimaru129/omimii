"use client";
import { usePathname } from "next/navigation";
import { useAuth } from "./auth";

/** Header right side: library link + login state. `shop`: goods / lotteries are on (ADR-0031). */
export function HeaderNav({ shop = false }: { shop?: boolean }) {
  const { ready, signedIn } = useAuth();
  const path = usePathname();
  return (
    <>
      <nav className="nav" aria-label="メイン">
        <a href="/" aria-current={path === "/" ? "page" : undefined}>ホーム</a>
        <a href="/library" aria-current={path.startsWith("/library") ? "page" : undefined}>ライブラリ</a>
        {shop ? <a href="/shop" aria-current={path.startsWith("/shop") ? "page" : undefined}>ショップ</a> : null}
      </nav>
      <div className="header-right">
        {!ready ? null : signedIn ? (
          <a className="btn ghost small" href="/account">アカウント</a>
        ) : (
          <a className="btn light small" href={`/login?next=${encodeURIComponent(path)}`}>ログイン</a>
        )}
      </div>
    </>
  );
}

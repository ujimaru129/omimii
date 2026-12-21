"use client";
import { usePathname } from "next/navigation";
import { useAuth } from "./auth";
import { useCart } from "./cart";

/** Header right side: library link + login state. `shop`: goods / lotteries are on (ADR-0031). */
export function HeaderNav({ shop = false }: { shop?: boolean }) {
  const { ready, signedIn } = useAuth();
  const path = usePathname();
  const cart = useCart();
  const pieces = cart?.reduce((n, l) => n + l.quantity, 0) ?? 0;
  // W05: on the sign-in page itself the "ログイン" button is not shown (the page is the sign-in)
  const onLogin = path === "/login" || path.startsWith("/login/");
  return (
    <>
      <nav className="nav" aria-label="メイン">
        <a href="/" aria-current={path === "/" ? "page" : undefined}>Home</a>
        <a href="/library" aria-current={path.startsWith("/library") ? "page" : undefined}>Library</a>
        {shop ? <a href="/shop" aria-current={path.startsWith("/shop") && path !== "/shop/cart" ? "page" : undefined}>Shop</a> : null}
        {shop && pieces > 0 ? <a href="/shop/cart" aria-current={path === "/shop/cart" ? "page" : undefined} className="cart-link" aria-label={`カート（${pieces}点）`}>
            <svg className="cart-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 8h12l-1 12H7L6 8Z M9 8V6a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
            <span className="cart-word">Cart</span><span className="cart-count">{pieces}</span>
          </a> : null}
      </nav>
      <div className="header-right">
        {!ready || (onLogin && !signedIn) ? null : signedIn ? (
          <a className="btn ghost small account-link" href="/account" aria-label="Me（アカウント）" aria-current={path.startsWith("/account") ? "page" : undefined}>
            <svg className="account-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M5 20c1.2-3.6 4-5.5 7-5.5s5.8 1.9 7 5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
            <span className="account-word">Me</span>
          </a>
        ) : (
          <a className="btn light small account-link login-link" href={`/login?next=${encodeURIComponent(path)}`} aria-label="ログイン">
            <svg className="account-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M5 20c1.2-3.6 4-5.5 7-5.5s5.8 1.9 7 5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
            <span className="account-word">ログイン</span>
          </a>
        )}
      </div>
    </>
  );
}

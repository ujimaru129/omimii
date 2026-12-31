"use client";
import { usePathname } from "next/navigation";
import { useAuth } from "./auth";
import { useCart } from "./cart";

/** Where a path belongs in the navigation (Home / Library / Shop / Cart / Me, docs/design/ui-rules.md rule 5). */
function current(path: string) {
  return {
    home: path === "/",
    library: path.startsWith("/library"),
    shop: path.startsWith("/shop") && path !== "/shop/cart",
    cart: path === "/shop/cart",
    me: path.startsWith("/account"),
  };
}

/**
 * The header on a PC (ADR-0048): the logo, Home / Library / Shop / Cart, and Me (or ログイン) on the right.
 * On phones the header is only the logo and <TabBar> carries the navigation. `shop`: goods / lotteries are on (ADR-0031).
 */
export function HeaderNav({ shop = false }: { shop?: boolean }) {
  const { ready, signedIn } = useAuth();
  const path = usePathname();
  const cart = useCart();
  const pieces = cart?.reduce((n, l) => n + l.quantity, 0) ?? 0;
  const on = current(path);
  // W05: on the sign-in page itself the "ログイン" link is not shown (the page is the sign-in)
  const onLogin = path === "/login" || path.startsWith("/login/");
  return (
    <>
      <nav className="nav" aria-label="メイン">
        <a href="/" aria-current={on.home ? "page" : undefined}>Home</a>
        <a href="/library" aria-current={on.library ? "page" : undefined}>Library</a>
        {shop ? <a href="/shop" aria-current={on.shop ? "page" : undefined}>Shop</a> : null}
        {shop && pieces > 0 ? (
          <a href="/shop/cart" aria-current={on.cart ? "page" : undefined} aria-label={`Cart（${pieces}点）`}>
            Cart<span className="cart-count" aria-hidden="true">{pieces}</span>
          </a>
        ) : null}
      </nav>
      <div className="header-right">
        {!ready || (onLogin && !signedIn) ? null : signedIn ? (
          <a className="nav-me account-link" href="/account" aria-label="Me（アカウント）" aria-current={on.me ? "page" : undefined}>Me</a>
        ) : (
          <a className="btn small account-link login-link" href={`/login?next=${encodeURIComponent(path)}`}>ログイン</a>
        )}
      </div>
    </>
  );
}

/** The tab bar on phones (ADR-0048 §5): Home / Library / Shop / Cart / Me at the bottom of the screen. */
export function TabBar({ shop = false }: { shop?: boolean }) {
  const { signedIn } = useAuth();
  const path = usePathname();
  const cart = useCart();
  const pieces = cart?.reduce((n, l) => n + l.quantity, 0) ?? 0;
  const on = current(path);
  // Me goes to sign-in while signed out (then back to the account page)
  const meHref = signedIn ? "/account" : `/login?next=${encodeURIComponent("/account")}`;
  return (
    <nav className="tabbar" aria-label="タブ">
      <a href="/" aria-current={on.home ? "page" : undefined}>Home</a>
      <a href="/library" aria-current={on.library ? "page" : undefined}>Library</a>
      {shop ? <a href="/shop" aria-current={on.shop ? "page" : undefined}>Shop</a> : null}
      {shop ? (
        <a href="/shop/cart" aria-current={on.cart ? "page" : undefined} aria-label={pieces > 0 ? `Cart（${pieces}点）` : "Cart"}>
          Cart{pieces > 0 ? <span className="cart-count" aria-hidden="true">{pieces}</span> : null}
        </a>
      ) : null}
      <a href={meHref} aria-current={on.me ? "page" : undefined}>Me</a>
    </nav>
  );
}

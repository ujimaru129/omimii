"use client";
import type { AdminMe } from "@mimii/domain";
import { usePathname } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { ApiError } from "../api";
import { mfaEnroll, mfaStatus, mfaVerify, signOut, useAuth, webAuthConfigured } from "../auth";
import { adm, hasRole, MeProvider, ROLE_LABEL } from "./ui";

type Gate =
  | { s: "loading" }
  | { s: "signed_out" }
  | { s: "not_staff" }
  | { s: "mfa_enroll"; factorId: string; qrSvg: string; secret: string }
  | { s: "mfa_verify"; factorId: string }
  | { s: "ready"; me: AdminMe }
  | { s: "error" };

/**
 * Entry to the CMS: signed in → staff role → TOTP (aal2). The server enforces the same rules on
 * every request; this gate only decides what to show.
 */
export function AdminShell({ brand, children }: { brand: string; children: ReactNode }) {
  const { ready, signedIn, email } = useAuth();
  const [gate, setGate] = useState<Gate>({ s: "loading" });
  const path = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  useTableLabels(gate.s === "ready");

  const check = useCallback(async () => {
    try {
      const me = await adm<AdminMe>("GET", "me");
      if (me.mfa) return setGate({ s: "ready", me });
      const st = await mfaStatus();
      if (st.verifiedFactorId) return setGate({ s: "mfa_verify", factorId: st.verifiedFactorId });
      const e = await mfaEnroll();
      setGate(e ? { s: "mfa_enroll", ...e } : { s: "error" });
    } catch (err) {
      setGate(err instanceof ApiError && err.status === 403 ? { s: "not_staff" } : err instanceof ApiError && err.status === 401 ? { s: "signed_out" } : { s: "error" });
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (!signedIn) {
      setGate({ s: "signed_out" });
      return;
    }
    void check();
  }, [ready, signedIn, check]);

  if (gate.s !== "ready") {
    return (
      <div className="adm adm-gate">
        <main className="adm-main" style={{ maxWidth: 520, margin: "0 auto", gridColumn: "1 / -1" }}>
          <a href="/admin" className="brand">
            <span className="brand-mark" aria-hidden="true" />
            {brand}
            <small>CMS</small>
          </a>
          <GateBody gate={gate} email={email} onVerified={check} />
        </main>
      </div>
    );
  }

  const me = gate.me;
  const nav = [
    { href: "/admin", label: "ダッシュボード", show: true },
    { href: "/admin/products", label: "作品", show: hasRole(me, "editor") },
    { href: "/admin/casts", label: "キャスト", show: hasRole(me, "editor") },
    { href: "/admin/shop", label: "ショップ", show: hasRole(me, "editor") || hasRole(me, "support") || hasRole(me, "finance") },
    // M45: shipping is reached from the menu too (it sits under ショップ). Same roles as the server.
    { href: "/admin/shop/orders", label: "発送管理", show: hasRole(me, "support") || hasRole(me, "finance"), child: true },
    { href: "/admin/sales", label: "売上", show: hasRole(me, "finance") },
    { href: "/admin/orders", label: "注文・返金", show: hasRole(me, "support") || hasRole(me, "finance") },
    { href: "/admin/cards", label: "ダウンロードカード", show: hasRole(me, "support") || hasRole(me, "finance") },
    { href: "/admin/royalties", label: "ロイヤリティ精算", show: hasRole(me, "finance") },
    { href: "/admin/payouts", label: "支払レポート照合", show: hasRole(me, "finance") },
    { href: "/admin/payees", label: "支払先・担当者", show: hasRole(me, "finance") },
    { href: "/admin/audit", label: "操作ログ", show: hasRole(me, "admin") },
  ];
  // The longest menu entry that matches wins (so /admin/shop/orders marks 発送管理, not ショップ).
  const matches = (href: string) => (href === "/admin" ? path === "/admin" : path === href || path.startsWith(`${href}/`));
  const active = nav.filter((n) => n.show && matches(n.href)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const current = (href: string) => href === active;
  return (
    <MeProvider value={me}>
      <div className="adm">
        <a className="visually-hidden" href="#adm-main">本文へ移動</a>
        <aside className="adm-side">
          <a href="/admin" className="brand">
            <span className="brand-mark" aria-hidden="true" />
            {brand}
            <small>CMS</small>
          </a>
          {/* Phones: the menu folds behind one button (the side bar does not fit). Desktop ignores the wrapper. */}
          <button
            type="button"
            className="adm-menu-btn btn ghost small"
            aria-expanded={menuOpen}
            aria-controls="adm-menu"
            onClick={() => setMenuOpen((o) => !o)}
          >
            {menuOpen ? "閉じる" : "メニュー"}
          </button>
          <div id="adm-menu" className="adm-menu" data-open={menuOpen ? "" : undefined}>
          <nav className="adm-nav" aria-label="管理メニュー">
            {nav.filter((n) => n.show).map((n) => (
              <a key={n.href} href={n.href} className={"child" in n && n.child ? "child" : undefined} aria-current={current(n.href) ? "page" : undefined}>
                {n.label}
              </a>
            ))}
          </nav>
          <div className="adm-me">
            <span className="sub" style={{ wordBreak: "break-all" }}>{email}</span>
            <div className="roles">
              {me.roles.map((r) => (
                <span key={r} className="badge ok">{ROLE_LABEL[r]}</span>
              ))}
            </div>
            <button
              type="button"
              className="btn ghost small"
              onClick={async () => {
                await signOut();
                location.href = "/";
              }}
            >
              ログアウト
            </button>
          </div>
          </div>
        </aside>
        <main className="adm-main" id="adm-main">
          {children}
        </main>
      </div>
    </MeProvider>
  );
}

/**
 * Phones show each table row as a card: every cell gets its column name (data-label) from the
 * table head, so the CSS can print it beside the value. Re-runs when the page content changes.
 */
function useTableLabels(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const root = document.getElementById("adm-main");
    if (!root) return;
    const headText = (cell: HTMLTableCellElement) => {
      const c = cell.cloneNode(true) as HTMLElement;
      c.querySelectorAll("[aria-hidden='true']").forEach((n) => n.remove());
      return (c.textContent ?? "").replace(/[↕▲▼]/g, "").trim();
    };
    const label = () => {
      for (const table of Array.from(root.querySelectorAll<HTMLTableElement>("table.t"))) {
        const head = table.tHead?.rows[table.tHead.rows.length - 1];
        if (!head) continue;
        const names: string[] = [];
        for (const c of Array.from(head.cells)) for (let i = 0; i < c.colSpan; i++) names.push(headText(c));
        const rows = [...Array.from(table.tBodies).flatMap((b) => Array.from(b.rows)), ...(table.tFoot ? Array.from(table.tFoot.rows) : [])];
        for (const row of rows) {
          let i = 0;
          for (const cell of Array.from(row.cells)) {
            const name = cell.colSpan > 1 ? "" : (names[i] ?? "");
            if (cell.dataset.label !== name) cell.dataset.label = name;
            i += cell.colSpan;
          }
        }
      }
    };
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(label);
    };
    label();
    // Attributes are not observed, so writing data-label does not trigger another pass.
    const obs = new MutationObserver(schedule);
    obs.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      obs.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [active]);
}

function GateBody({ gate, email, onVerified }: { gate: Gate; email: string | null; onVerified: () => Promise<void> }) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (gate.s === "loading") return <div className="center"><div className="spinner" role="status" aria-label="確認中" /></div>;
  if (!webAuthConfigured) return <p className="note warn">ログインが設定されていません（NEXT_PUBLIC_SUPABASE_URL / ANON_KEY）。</p>;
  if (gate.s === "signed_out") {
    return (
      <section className="panel">
        <h2>運営スタッフ用の管理画面です</h2>
        <p className="sub">スタッフのアカウントでログインしてください。ログイン後に二段階認証を行います。</p>
        <a className="btn" href="/login?next=/admin">ログイン</a>
      </section>
    );
  }
  if (gate.s === "not_staff") {
    return (
      <section className="panel">
        <h2>権限がありません</h2>
        <p className="sub">{email} はスタッフとして登録されていません。管理者に権限の付与を依頼してください。</p>
        <a className="btn ghost" href="/">ストアに戻る</a>
      </section>
    );
  }
  if (gate.s === "error") return <p className="note warn">確認できませんでした。時間をおいて読み込み直してください。</p>;
  if (gate.s === "ready") return null;

  const submit = async () => {
    setBusy(true);
    setErr(null);
    const ok = await mfaVerify(gate.factorId, code.trim());
    setBusy(false);
    if (!ok) {
      setErr("コードが正しくないか、有効期限が切れています。新しいコードを入力してください。");
      return;
    }
    await onVerified();
  };

  return (
    <section className="panel">
      <h2>二段階認証</h2>
      {gate.s === "mfa_enroll" ? (
        <>
          <p className="sub">管理画面では認証アプリ（Google Authenticator など）のコードが必要です。QR コードを読み取り、表示された 6 桁を入力してください。</p>
          <img className="qr" alt="認証アプリ登録用の QR コード" src={gate.qrSvg} />
          <details>
            <summary className="sub">QR コードを読み取れない場合</summary>
            <p className="mono" style={{ marginTop: 8 }}>{gate.secret}</p>
          </details>
        </>
      ) : (
        <p className="sub">認証アプリに表示されている 6 桁のコードを入力してください。</p>
      )}
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="field">
          <label htmlFor="totp">確認コード</label>
          <input id="totp" className="input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        </div>
        {err ? <p className="error" role="alert">{err}</p> : null}
        <button className="btn" disabled={busy || code.length !== 6}>{busy ? "確認中…" : "確認する"}</button>
      </form>
      {/* M84: a way back when the wrong account was used. */}
      <p className="sub adm-gate-out">
        {email ? <span style={{ wordBreak: "break-all" }}>{email} でログイン中。</span> : null}
        <button
          type="button"
          className="btn-text"
          onClick={async () => {
            await signOut();
            location.href = "/login?next=/admin";
          }}
        >
          ログアウトして別のアカウントで入る
        </button>
      </p>
    </section>
  );
}

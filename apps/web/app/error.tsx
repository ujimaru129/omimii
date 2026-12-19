"use client";

/**
 * Last-resort screen when a page fails to render (a bug or a failed server render). No error details
 * are shown: they can hold internal information. The digest lets support find the server log line.
 */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="wrap narrow" style={{ paddingTop: 64 }}>
      <div className="center" role="alert">
        <h1 style={{ fontSize: 32 }}>表示できませんでした</h1>
        <p className="sub">時間をおいてもう一度お試しください。お支払いが済んでいれば、ご購入の記録は消えません。</p>
        {error.digest ? <p className="sub">問い合わせ番号：{error.digest}</p> : null}
        <div className="cta">
          <button type="button" className="btn" onClick={() => reset()}>もう一度読み込む</button>
          <a href="/" className="btn ghost">ホームへ</a>
        </div>
      </div>
    </main>
  );
}

export default function NotFound() {
  return (
    <main className="wrap narrow" style={{ paddingTop: 64 }}>
      <div className="center">
        <h1 style={{ fontSize: 36 }}>ページが見つかりません</h1>
        <p className="sub">販売が終了したか、URL が変わった可能性があります。</p>
        <a href="/" className="btn">トップへ</a>
      </div>
    </main>
  );
}

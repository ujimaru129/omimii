import { Ja } from "../src/client/Ja";

export default function NotFound() {
  return (
    <main className="wrap narrow" style={{ paddingTop: 64 }}>
      <div className="center">
        <h1 style={{ fontSize: 36 }}>ページが見つかりません</h1>
        {/* W62: a general sentence (any page can be missing, not only a work) */}
        <p className="sub"><Ja>お探しのページは見つかりませんでした。URL が変わったか、ページがなくなった可能性があります。</Ja></p>
        <a href="/" className="btn">ホームへ</a>
      </div>
    </main>
  );
}

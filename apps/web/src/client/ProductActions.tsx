"use client";
import { formatYen, isPhotobookKind, type ProductDetail } from "@mimii/domain";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import { api } from "./api";
import { useAuth } from "./auth";
import { track } from "./track";
import { Tag } from "./ui";

type Props = {
  product: { id: string; slug: string; title: string; kind: string; previewUrl: string | null; purchasable: boolean; price: number | null; trackIds: string[] };
  /** FEATURE_GIFTS (ADR-0032): show "プレゼントする". Owners can give it too. */
  gift?: boolean;
};

/**
 * P01/W01 action row: preview button (independent short file) and the purchase entry.
 * Ownership comes from GET /v1/products/:id with the user's token; the price shown is the server's.
 */
export function ProductActions({ product: p, gift = false }: Props) {
  const { ready, signedIn } = useAuth();
  const [owned, setOwned] = useState<{ tracks: Set<string>; photobook: boolean } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const previewCounted = useRef(false);

  useEffect(() => track({ name: "view_product", productId: p.id }), [p.id]);

  useEffect(() => {
    if (!signedIn) return setOwned(null);
    let live = true;
    api<ProductDetail>("GET", `/v1/products/${p.id}`).then((d) => live && setOwned({ tracks: new Set(d.ownedTrackIds), photobook: d.photobook?.owned === true })).catch(() => live && setOwned(null));
    return () => { live = false; };
  }, [signedIn, p.id]);

  const premium = isPhotobookKind(p.kind);
  const withVoice = p.kind !== "photobook";
  const ownedCount = owned ? p.trackIds.filter((t) => owned.tracks.has(t)).length : 0;
  // A photobook product is owned only through its own purchase: singles do not include the photos.
  const allOwned = premium ? owned?.photobook === true : p.trackIds.length > 0 && ownedCount === p.trackIds.length;

  function togglePreview() {
    const a = audio.current;
    if (!a) return;
    setPreviewError(false);
    if (a.paused) a.play().catch(() => setPreviewError(true));
    else a.pause();
  }

  return (
    <div className="actions">
      {p.previewUrl && !allOwned ? (
        <>
          {/* W22: after a failed preview the button shows "try again" and the message is in the error colour */}
          <button className="round light" type="button" onClick={togglePreview} aria-label={playing ? "試聴を停止" : previewError ? "もう一度試聴する" : "無料で試聴（約1分）"}>
            <Icon name={playing ? "pause" : previewError ? "retry" : "play"} size={26} />
          </button>
          <audio
            ref={audio}
            src={p.previewUrl}
            preload="none"
            onPlay={() => {
              setPlaying(true);
              if (!previewCounted.current) track({ name: "preview_start", productId: p.id });
              previewCounted.current = true;
            }}
            onPause={() => setPlaying(false)}
            onEnded={() => { setPlaying(false); setLeft(null); track({ name: "preview_complete", productId: p.id }); }}
            onTimeUpdate={(e) => setLeft(Math.max(0, Math.ceil(e.currentTarget.duration - e.currentTarget.currentTime)) || null)}
          />
          <span className={previewError ? "error" : "sub"} aria-live="polite" style={{ minWidth: 92 }}>{previewError ? "試聴を再生できませんでした。もう一度お試しください" : playing ? `試聴中・残り${left ?? "–"}秒` : "無料で試聴"}</span>
        </>
      ) : null}

      <div className="buy">
        {ownedCount > 0 && !allOwned ? <span className="sub">{premium ? `音声のうち${ownedCount}本はシングルで購入済み（写真集は含まれません・差額の精算はありません）` : `このセットのうち${ownedCount}本は購入済み（差額の精算はありません）`}</span> : null}
        {/* W20: a small "購入済み" tag beside the button when the visitor owns the whole product */}
        {allOwned ? <Tag tone="done">購入済み</Tag> : null}
        {allOwned ? (
          premium ? (
            <span style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <a className="btn" href={`/library/photobooks/${p.id}`}>写真集を見る</a>
              {withVoice ? <a className="btn ghost" href="/library"><Icon name="play" size={18} />音声を聴く</a> : null}
            </span>
          ) : <a className="btn" href="/library"><Icon name="play" size={18} />ライブラリで聴く</a>
        ) : !p.purchasable || p.price == null ? (
          <span className="btn" role="button" aria-disabled="true">現在販売していません</span>
        ) : !ready ? (
          <span className="btn" aria-disabled="true">{`${formatYen(p.price)}で購入`}</span>
        ) : signedIn ? (
          <a className="btn" href={`/purchase/${p.slug}`}>{`${formatYen(p.price)}で購入`}<span className="visually-hidden">（税込）</span></a>
        ) : (
          <a className="btn" href={`/login?next=${encodeURIComponent(`/purchase/${p.slug}`)}`}>{`ログインして購入・${formatYen(p.price)}`}</a>
        )}
        {gift && p.purchasable && p.price != null ? (
          <a className="btn ghost" href={`/gift/new/${p.slug}`}><Icon name="gift" size={18} />プレゼントする</a>
        ) : null}
      </div>
    </div>
  );
}

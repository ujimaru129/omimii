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
  /** A photobook without a preview: 「サンプルを見る」 jumps to the samples on the page. */
  samplesHref?: string | null;
};

/**
 * P01/W01 action row (ADR-0048 §5): 「試聴する」 (the independent short file; secondary, white 18%) and
 * 「¥550 で購入」 (primary, white with the work's colour) side by side, then gifts and small notes.
 * Ownership comes from GET /v1/products/:id with the user's token; the price shown is the server's.
 */
export function ProductActions({ product: p, gift = false, samplesHref = null }: Props) {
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

  const previewing = p.previewUrl && !allOwned;
  const status = previewError ? "試聴を再生できませんでした。もう一度お試しください" : playing ? `試聴中・残り${left ?? "–"}秒` : "試聴する";

  return (
    <div className="actions">
      <div className="act-row">
        {previewing ? (
          <>
            {/* W22: after a failed preview it says "try again" */}
            <button className="btn ghost" type="button" onClick={togglePreview} aria-label={playing ? "試聴を停止" : previewError ? "もう一度試聴する" : "試聴する（無料・約1分）"}>
              <Icon name={playing ? "pause" : previewError ? "retry" : "play"} size={18} />
              {playing ? "試聴を停止" : previewError ? "もう一度試聴する" : "試聴する"}
            </button>
            <audio
              ref={audio}
              src={p.previewUrl ?? undefined}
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
          </>
        ) : samplesHref && !allOwned ? <a className="btn ghost" href={samplesHref}>サンプルを見る</a> : null}
        {allOwned ? (
          premium ? (
            <>
              <a className="btn" href={`/library/photobooks/${p.id}`}>写真集を見る</a>
              {withVoice ? <a className="btn ghost" href="/library"><Icon name="play" size={18} />音声を聴く</a> : null}
            </>
          ) : <a className="btn" href="/library"><Icon name="play" size={18} />ライブラリで聴く</a>
        ) : !p.purchasable || p.price == null ? (
          <span className="btn" role="button" aria-disabled="true">現在販売していません</span>
        ) : !ready ? (
          <span className="btn" aria-disabled="true">{`${formatYen(p.price)} で購入`}</span>
        ) : signedIn ? (
          <a className="btn" href={`/purchase/${p.slug}`}>{`${formatYen(p.price)} で購入`}<span className="visually-hidden">（税込）</span></a>
        ) : (
          <a className="btn" href={`/login?next=${encodeURIComponent(`/purchase/${p.slug}`)}`}>{`${formatYen(p.price)} で購入`}<span className="visually-hidden">（ログインが必要です）</span></a>
        )}
      </div>
      {gift && p.purchasable && p.price != null ? (
        <a className="btn ghost" href={`/gift/new/${p.slug}`}><Icon name="gift" size={18} />プレゼントする</a>
      ) : null}
      <div className="act-notes">
        {/* the preview's state, read out as it changes; idle it repeats the button's words, so it is only for screen readers */}
        {previewing ? <span className={previewError ? "error" : playing ? "sub" : "visually-hidden"} aria-live="polite">{status}</span> : null}
        {/* W20: a small "購入済み" tag when the visitor owns the whole product */}
        {allOwned ? <Tag tone="done">購入済み</Tag> : null}
        {ownedCount > 0 && !allOwned ? <span className="sub">{premium ? `音声のうち${ownedCount}本はシングルで購入済み（写真集は含まれません・差額の精算はありません）` : `このセットのうち${ownedCount}本は購入済み（差額の精算はありません）`}</span> : null}
      </div>
    </div>
  );
}

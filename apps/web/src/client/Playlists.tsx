"use client";
import {
  formatDuration,
  isPlayable,
  type LibraryItem,
  moveItem,
  PLAYLIST_MAX,
  PLAYLIST_NAME_MAX,
  playlistCountText,
  type PlaylistDetail,
  type PlaylistListResponse,
  type PlaylistSummary,
} from "@mimii/domain";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Art } from "../components";
import { Icon } from "../icons";
import { api, ApiError, errorText } from "./api";

/**
 * Playlists on the web library (Phase2 P2-2, ADR-0016). Same API as the apps; the server checks every
 * added track against the buyer's grants, so the UI only offers tracks from the library. Hidden while
 * the server answers 404 `feature_disabled` (FEATURE_PLAYLISTS off).
 */
export interface PlaylistsState {
  /** null while unknown; false when the feature is off on the server. */
  enabled: boolean | null;
  items: PlaylistSummary[];
  error: string | null;
  reload: () => Promise<void>;
}

export function playlistErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.reason === "version_conflict") return "別の画面・端末で変更されていたため、最新の内容を読み込みました。もう一度操作してください。";
    if (e.reason === "playlist_limit") return `プレイリストは ${PLAYLIST_MAX} 個まで、1 つに 200 本まで作れます。`;
    if (e.status === 403) return "購入していない作品や、返金済みの作品は追加できません。";
    if (e.status === 404) return "プレイリストが見つかりません。削除された可能性があります。";
    if (e.status === 400) return `名前は 1〜${PLAYLIST_NAME_MAX} 文字で入力してください。`;
  }
  return errorText(e);
}

export function usePlaylists(signedIn: boolean): PlaylistsState {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [items, setItems] = useState<PlaylistSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const r = await api<PlaylistListResponse>("GET", "/v1/playlists");
      setItems(r.items);
      setEnabled(true);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.reason === "feature_disabled") setEnabled(false);
      else setError(playlistErrorText(e));
    }
  }, []);
  useEffect(() => {
    if (signedIn) void reload();
  }, [signedIn, reload]);
  return { enabled, items, error, reload };
}

interface PlayControls {
  onPlay: (items: LibraryItem[], index: number) => void;
  currentTrackId: string | null;
  playing: boolean;
  onToggle: () => void;
}

// ------------------------------------------------------------------------------------- list
export function PlaylistsTab({ state, ...play }: { state: PlaylistsState } & PlayControls) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (openId) {
    return <PlaylistView id={openId} onBack={() => { setOpenId(null); void state.reload(); }} {...play} />;
  }

  const full = state.items.length >= PLAYLIST_MAX;
  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setMsg(null);
    try {
      const d = await api<PlaylistDetail>("POST", "/v1/playlists", { name });
      setName("");
      await state.reload();
      setOpenId(d.id);
    } catch (err) {
      setMsg(playlistErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pl" style={{ display: "grid", gap: 16, marginTop: 16 }}>
      <form className="pl-new" onSubmit={(e) => void create(e)}>
        <label htmlFor="pl-name" className="sub">新しいプレイリスト</label>
        <div className="pl-new-row">
          <input id="pl-name" className="input" maxLength={PLAYLIST_NAME_MAX} placeholder="例：寝る前に" value={name} disabled={full || busy} onChange={(e) => setName(e.target.value)} />
          <button className="btn" disabled={full || busy || !name.trim()}>作成</button>
        </div>
        {full ? <p className="sub">プレイリストは {PLAYLIST_MAX} 個まで作れます。使わないものを削除してください。</p> : null}
      </form>
      {msg || state.error ? <p className="note warn" role="alert">{msg ?? state.error}</p> : null}
      {state.items.length === 0 ? (
        <div className="panel">
          <p>プレイリストはまだありません。</p>
          <p className="sub">名前を付けて作成し、ライブラリの作品の「＋」から追加します。購入した作品だけを入れられます。</p>
        </div>
      ) : (
        <ul className="rows">
          {state.items.map((p) => (
            <li key={p.id}>
              <button type="button" className="row" onClick={() => setOpenId(p.id)} aria-label={`${p.name}、${playlistCountText(p)}、${formatDuration(p.durationMs)}`}>
                <Art src={p.artworkUrls[0] ?? null} alt="" seed={p.name} />
                <span style={{ minWidth: 0 }}>
                  <b>{p.name}</b>
                  <span className="sub">{[playlistCountText(p), p.durationMs ? formatDuration(p.durationMs) : null].filter(Boolean).join("・")}</span>
                </span>
                <span className="icon-btn" aria-hidden="true"><Icon name="next" size={18} /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------- detail
function PlaylistView({ id, onBack, onPlay, currentTrackId, playing, onToggle }: { id: string; onBack: () => void } & PlayControls) {
  const [d, setD] = useState<PlaylistDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [name, setName] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<PlaylistDetail>("GET", `/v1/playlists/${id}`);
      setD(r);
      setName(r.name);
    } catch (e) {
      setError(playlistErrorText(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  // Move focus to the playlist's name once it is on screen (the list it was opened from is gone).
  const loadedId = d?.id;
  useEffect(() => {
    if (loadedId) heading.current?.focus();
  }, [loadedId]);

  if (!d) {
    return (
      <div style={{ marginTop: 16 }}>
        <button type="button" className="btn ghost small" onClick={onBack}><Icon name="back" size={16} /> プレイリスト一覧</button>
        {error ? <p className="note warn" role="alert">{error}</p> : <div className="spinner" aria-label="読み込み中" />}
      </div>
    );
  }

  const save = async (next: { name?: string; trackIds?: string[] }, done: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<PlaylistDetail>("PUT", `/v1/playlists/${id}`, {
        name: next.name ?? d.name,
        trackIds: next.trackIds ?? d.items.map((i) => i.trackId),
        expectedVersion: d.version,
      });
      setD(r);
      setName(r.name);
      setStatus(done);
      return true;
    } catch (e) {
      setError(playlistErrorText(e));
      if (e instanceof ApiError && e.reason === "version_conflict") await load();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const ids = d.items.map((i) => i.trackId);
  const playable = d.items.filter(isPlayable);
  const playFrom = (item: LibraryItem) => {
    const i = playable.findIndex((x) => x.trackId === item.trackId);
    if (i >= 0) onPlay(playable, i);
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api("DELETE", `/v1/playlists/${id}`);
      onBack();
    } catch (e) {
      setError(playlistErrorText(e));
      setBusy(false);
    }
  };

  return (
    <section className="pl-detail" aria-labelledby="pl-title" style={{ display: "grid", gap: 16, marginTop: 16 }}>
      <div>
        <button type="button" className="btn ghost small" onClick={onBack}><Icon name="back" size={16} /> プレイリスト一覧</button>
      </div>
      <div className="pl-head">
        <Art src={d.artworkUrls[0] ?? null} alt="" seed={d.name} />
        <div style={{ minWidth: 0, display: "grid", gap: 4 }}>
          <p className="eyebrow">プレイリスト</p>
          <h2 id="pl-title" ref={heading} tabIndex={-1} style={{ fontSize: 28, margin: 0, overflowWrap: "anywhere" }}>{d.name}</h2>
          <p className="sub">{[playlistCountText(d), d.durationMs ? formatDuration(d.durationMs) : null].filter(Boolean).join("・")}</p>
        </div>
      </div>
      <div className="btn-row" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {playable.length ? (
          <button className="round" type="button" aria-label={`${d.name}をすべて再生`} onClick={() => playable[0] && playFrom(playable[0])}><Icon name="play" size={26} /></button>
        ) : null}
        <button type="button" className="btn ghost small" aria-expanded={renaming} onClick={() => { setRenaming(!renaming); setConfirmDelete(false); }}>名前を変更</button>
        <button type="button" className="btn ghost small" aria-expanded={confirmDelete} onClick={() => { setConfirmDelete(!confirmDelete); setRenaming(false); }}>削除</button>
      </div>
      {renaming ? (
        <form
          className="pl-new"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ name }, "名前を変更しました").then((ok) => ok && setRenaming(false));
          }}
        >
          <label htmlFor="pl-rename" className="sub">プレイリストの名前（{PLAYLIST_NAME_MAX} 文字まで）</label>
          <div className="pl-new-row">
            <input id="pl-rename" className="input" maxLength={PLAYLIST_NAME_MAX} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            <button className="btn" disabled={busy || !name.trim()}>保存</button>
          </div>
        </form>
      ) : null}
      {confirmDelete ? (
        <div className="note" role="group" aria-label="プレイリストの削除">
          <p style={{ margin: "0 0 8px" }}>「{d.name}」を削除しますか？ 入っている作品の購入やダウンロードはそのまま残ります。</p>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn danger small" disabled={busy} onClick={() => void remove()}>削除する</button>
            <button type="button" className="btn ghost small" onClick={() => setConfirmDelete(false)}>やめる</button>
          </div>
        </div>
      ) : null}
      {error ? <p className="note warn" role="alert">{error}</p> : null}
      <p className="visually-hidden" role="status" aria-live="polite">{status}</p>
      {d.items.length === 0 ? (
        <div className="panel">
          <p>まだ作品が入っていません。</p>
          <p className="sub">「作品」タブで、作品の右にある「＋」から追加できます。</p>
        </div>
      ) : (
        <ol className="rows pl-items">
          {d.items.map((it, i) => {
            const can = isPlayable(it);
            const current = currentTrackId === it.trackId;
            const note = it.grant === "revoked" ? "返金済みのため再生できません" : it.grant === "blocked" ? "配信を停止しています" : !can ? "準備中です" : null;
            return (
              <li key={it.trackId} className="pl-item">
                <button
                  type="button"
                  className={`row${current ? " is-playing" : ""}`}
                  aria-disabled={can ? undefined : true}
                  onClick={() => (!can ? undefined : current ? onToggle() : playFrom(it))}
                  aria-label={[it.title, note ?? `${it.cast.name}・${formatDuration(it.durationMs)}`, `${i + 1}曲目`, current ? (playing ? "再生中" : "一時停止中") : null].filter(Boolean).join("、")}
                >
                  <Art src={it.artworkUrl} alt="" seed={it.title} />
                  <span style={{ minWidth: 0 }}>
                    <b>{it.title}</b>
                    <span className="sub">{note ?? [it.cast.name, formatDuration(it.durationMs)].join("・")}</span>
                  </span>
                  <span className="icon-btn" aria-hidden="true">{current && playing ? <Icon name="pause" /> : <Icon name="play" />}</span>
                </button>
                <span className="pl-tools">
                  <button type="button" className="icon-btn" disabled={busy || i === 0} aria-label={`「${it.title}」を上へ`} onClick={() => void save({ trackIds: moveItem(ids, i, i - 1) }, `「${it.title}」を ${i} 曲目に移動しました`)}><Icon name="up" size={20} /></button>
                  <button type="button" className="icon-btn" disabled={busy || i === d.items.length - 1} aria-label={`「${it.title}」を下へ`} onClick={() => void save({ trackIds: moveItem(ids, i, i + 1) }, `「${it.title}」を ${i + 2} 曲目に移動しました`)}><Icon name="down" size={20} /></button>
                  <button type="button" className="icon-btn" disabled={busy} aria-label={`「${it.title}」をプレイリストから外す`} onClick={() => void save({ trackIds: ids.filter((x) => x !== it.trackId) }, `「${it.title}」を外しました`)}><Icon name="close" size={18} /></button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------------------- add dialog
/** Modal opened from a library row's "＋". Native <dialog>: focus is kept inside, Esc closes. */
export function AddToPlaylistDialog({ item, state, onClose }: { item: LibraryItem | null; state: PlaylistsState; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (item && !dlg.open) {
      setMsg(null);
      setName("");
      dlg.showModal();
    } else if (!item && dlg.open) dlg.close();
  }, [item]);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg({ text: await fn(), ok: true });
      await state.reload();
    } catch (e) {
      setMsg({ text: playlistErrorText(e), ok: false });
    } finally {
      setBusy(false);
    }
  };

  const full = state.items.length >= PLAYLIST_MAX;
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="add-pl-title" onClose={onClose}>
      {item ? (
        <div style={{ display: "grid", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "start", gap: 8 }}>
            <h2 id="add-pl-title" style={{ fontSize: 18, margin: 0, flex: 1 }}>プレイリストに追加</h2>
            <button type="button" className="icon-btn" aria-label="閉じる" onClick={onClose}><Icon name="close" size={18} /></button>
          </div>
          <p className="sub" style={{ margin: 0 }}>{item.title}</p>
          {state.items.length ? (
            <ul className="pl-choices">
              {state.items.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const r = await api<PlaylistDetail>("POST", `/v1/playlists/${p.id}/items`, { trackId: item.trackId });
                        return r.version === p.version ? `「${p.name}」にはすでに入っています` : `「${p.name}」に追加しました`;
                      })
                    }
                  >
                    <span style={{ flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                    <span className="sub">{p.trackCount}本</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <form
            className="pl-new"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              void run(async () => {
                const r = await api<PlaylistDetail>("POST", "/v1/playlists", { name, trackIds: [item.trackId] });
                setName("");
                return `「${r.name}」を作成して追加しました`;
              });
            }}
          >
            <label htmlFor="add-pl-name" className="sub">新しいプレイリストを作って追加</label>
            <div className="pl-new-row">
              <input id="add-pl-name" className="input" maxLength={PLAYLIST_NAME_MAX} placeholder="例：通勤用" value={name} disabled={full || busy} onChange={(e) => setName(e.target.value)} />
              <button className="btn" disabled={full || busy || !name.trim()}>作成</button>
            </div>
            {full ? <p className="sub">プレイリストは {PLAYLIST_MAX} 個まで作れます。</p> : null}
          </form>
          <p role="status" aria-live="polite" className={msg && !msg.ok ? "note warn" : msg ? "note" : "visually-hidden"}>{msg?.text ?? ""}</p>
        </div>
      ) : null}
    </dialog>
  );
}

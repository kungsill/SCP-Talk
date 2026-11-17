import { useEffect, useRef, useState } from 'react';
import { EMOJI_GROUPS, REACTIONS, findSticker, loadStickers, stickerSrc, type ReactionChip, type StickerCatalog } from '../lib/chatfun';

/** The sticker catalog once it has loaded (null until then or when missing). */
export function useStickers(): StickerCatalog | null {
  const [catalog, setCatalog] = useState<StickerCatalog | null>(null);
  useEffect(() => {
    let live = true;
    void loadStickers().then((c) => live && setCatalog(c));
    return () => {
      live = false;
    };
  }, []);
  return catalog;
}

/** Closes a popover on Escape or a click outside it. */
function useDismiss(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current && !ref.current.contains(t) && !t.closest('[data-picker-toggle]')) onClose();
    };
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', down);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', down);
    };
  }, [onClose]);
  return ref;
}

export function EmojiPicker({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const [group, setGroup] = useState(0);
  const ref = useDismiss(onClose);
  return (
    <div className="picker emoji-picker" role="dialog" aria-label="เลือกอิโมจิ" ref={ref}>
      <div className="picker-tabs" role="tablist">
        {EMOJI_GROUPS.map((g, i) => (
          <button key={g.name} type="button" role="tab" aria-selected={i === group} title={g.name} aria-label={g.name} onClick={() => setGroup(i)}>
            {g.icon}
          </button>
        ))}
      </div>
      <div className="emoji-grid">
        {EMOJI_GROUPS[group].emoji.map((e) => (
          <button key={e} type="button" onClick={() => onPick(e)} aria-label={e}>
            {e}
          </button>
        ))}
      </div>
    </div>
  );
}

export function StickerPicker({ catalog, onPick, onClose }: { catalog: StickerCatalog | null; onPick: (id: string) => void; onClose: () => void }) {
  const [pack, setPack] = useState(0);
  const ref = useDismiss(onClose);
  const p = catalog?.packs[pack];
  return (
    <div className="picker sticker-picker" role="dialog" aria-label="เลือกสติกเกอร์" ref={ref}>
      {!catalog ? (
        <p className="muted small pad">กำลังโหลดสติกเกอร์…</p>
      ) : (
        <>
          <div className="picker-tabs" role="tablist">
            {catalog.packs.map((x, i) => (
              <button key={x.id} type="button" role="tab" aria-selected={i === pack} className="pack-tab" onClick={() => setPack(i)}>
                {x.stickers[0] && <img src={stickerSrc(`${x.id}/${x.stickers[0].id}`, true) ?? ''} alt="" />}
                {x.name}
              </button>
            ))}
          </div>
          <div className="sticker-grid">
            {p?.stickers.map((s) => (
              <button key={s.id} type="button" title={s.label} aria-label={'สติกเกอร์ ' + s.label} onClick={() => onPick(`${p.id}/${s.id}`)}>
                <img src={stickerSrc(`${p.id}/${s.id}`, true) ?? ''} alt="" loading="lazy" />
                {s.caption && <span>{s.caption}</span>}
              </button>
            ))}
          </div>
          {p && <p className="picker-credit">{p.credit}</p>}
        </>
      )}
    </div>
  );
}

/** A sticker as sent in chat: the picture, plus its caption for captioned packs. */
export function StickerView({ id, catalog }: { id: string; catalog: StickerCatalog | null }) {
  const src = stickerSrc(id);
  const info = findSticker(id, catalog);
  const [broken, setBroken] = useState(false);
  if (!src || broken) return <span className="muted">[สติกเกอร์]</span>;
  return (
    <span className="sticker">
      <img src={src} alt={'สติกเกอร์ ' + (info?.label ?? '')} width={132} height={132} onError={() => setBroken(true)} />
      {info?.caption && <span className="sticker-caption">{info.caption}</span>}
    </span>
  );
}

/** The quick reactions row (in the message menu and on hover). */
export function ReactionBar({ current, onPick }: { current: string | null; onPick: (emoji: string | null) => void }) {
  return (
    <div className="reaction-bar" role="group" aria-label="ตอบด้วยอิโมจิ">
      {REACTIONS.map((e) => (
        <button key={e} type="button" className={e === current ? 'on' : undefined} aria-pressed={e === current} aria-label={'ตอบด้วย ' + e} onClick={() => onPick(e === current ? null : e)}>
          {e}
        </button>
      ))}
    </div>
  );
}

/** Reaction counts under a bubble; tapping one adds or removes mine. */
export function ReactionChips({ chips, onToggle }: { chips: ReactionChip[]; onToggle: (emoji: string, mine: boolean) => void }) {
  if (chips.length === 0) return null;
  return (
    <div className="reactions">
      {chips.map((c) => (
        <button key={c.emoji} type="button" className={'reaction' + (c.mine ? ' mine' : '')} title={c.title} aria-label={`${c.emoji} ${c.count} คน: ${c.title}`} aria-pressed={c.mine} onClick={() => onToggle(c.emoji, c.mine)}>
          {c.emoji}
          {c.count > 1 && <span>{c.count}</span>}
        </button>
      ))}
    </div>
  );
}

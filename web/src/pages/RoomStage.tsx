import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { CarouselLayout, FocusLayoutContainer, GridLayout, TrackLoop, useSpeakingParticipants, type TrackReferenceOrPlaceholder } from '@livekit/components-react';
import { Track } from 'livekit-client';
import { Check, ChevronRight, LayoutGrid, Maximize, Minimize, PanelLeftClose, PanelLeftOpen, Users, ZoomIn, ZoomOut } from 'lucide-react';
import { pickFocus, tileWidth, TILE_STEPS, type Layout } from '../lib/meetroom';
import { Tile } from './Tile';
import { ReactionFeed } from './MeetFx';

const LAYOUTS: { id: Layout; label: string }[] = [
  { id: 'grid', label: 'ตาราง (เห็นทุกคน)' },
  { id: 'speaker', label: 'เน้นคนพูด' },
  { id: 'top', label: 'คนพูด + แถบด้านบน' },
];

const keyOf = (t: TrackReferenceOrPlaceholder) => t.participant.identity + ':' + t.source;

/** The chosen layout and tile size, kept for the next meeting on this device. */
export function useRoomView() {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem('scp.meet.view') || '{}') as { layout?: Layout; step?: number };
    } catch {
      return {};
    }
  })();
  const [layout, setLayout] = useState<Layout>(saved.layout ?? 'grid');
  const [step, setStep] = useState(saved.step ?? 0);
  // The small pictures beside a big one (a shared screen, the whiteboard):
  // folded away they leave a tab on the edge. Not kept: each meeting starts with them shown.
  const [strip, setStrip] = useState(true);
  useEffect(() => {
    localStorage.setItem('scp.meet.view', JSON.stringify({ layout, step }));
  }, [layout, step]);
  return { layout, setLayout, step, setStep, strip, setStrip };
}

/**
 * The pictures of a meeting: everyone in a grid (fitted, or at a chosen size
 * and scrolled), or one big picture (a shared screen, the whiteboard, else
 * whoever spoke last) with the rest small beside or above it.
 */
export function RoomStage({
  tracks,
  layout,
  step,
  board,
  strip = true,
  onStrip,
}: {
  tracks: TrackReferenceOrPlaceholder[];
  layout: Layout;
  step: number;
  board?: ReactNode;
  /** Show the small pictures beside the big one; false folds them into a tab. */
  strip?: boolean;
  onStrip?: (show: boolean) => void;
}) {
  useSpeakingParticipants(); // a new speaker changes who is big
  const screen = tracks.find((t) => t.source === Track.Source.ScreenShare && t.publication);
  const width = tileWidth(step);

  let stage: ReactNode;
  if (!board && !screen && layout === 'grid') {
    stage = width ? (
      <div className="room-grid-sized" style={{ ['--tile' as string]: width + 'px' }}>
        <TrackLoop tracks={tracks}>
          <Tile />
        </TrackLoop>
      </div>
    ) : (
      <GridLayout tracks={tracks}>
        <Tile />
      </GridLayout>
    );
  } else {
    const id = board
      ? null
      : pickFocus(
          tracks.map((t) => ({
            id: keyOf(t),
            isLocal: t.participant.isLocal,
            isScreen: t.source === Track.Source.ScreenShare,
            lastSpokeAt: t.participant.lastSpokeAt?.getTime() ?? 0,
          })),
        );
    const focus = tracks.find((t) => keyOf(t) === id);
    const rest = focus ? tracks.filter((t) => t !== focus) : tracks;
    const big = board ?? (focus ? <Tile trackRef={focus} /> : null);
    stage = !strip && rest.length > 0 ? (
      <div className="room-solo">
        {board ? <div className="room-focus-board">{board}</div> : big}
        <button type="button" className="room-strip-tab" aria-label={`แสดงภาพผู้เข้าร่วม (${rest.length})`} title="แสดงภาพผู้เข้าร่วม" onClick={() => onStrip?.(true)}>
          <Users size={16} aria-hidden />
          <span>{rest.length}</span>
          <ChevronRight size={14} aria-hidden />
        </button>
      </div>
    ) : layout === 'top' ? (
        <div className="room-top">
          {rest.length > 0 && (
            <CarouselLayout tracks={rest} orientation="horizontal">
              <Tile />
            </CarouselLayout>
          )}
          <div className="room-top-focus">{big}</div>
        </div>
      ) : (
        <FocusLayoutContainer>
          {rest.length > 0 && (
            <CarouselLayout tracks={rest}>
              <Tile />
            </CarouselLayout>
          )}
          {board ? <div className="room-focus-board">{board}</div> : big}
        </FocusLayoutContainer>
      );
  }
  return (
    <>
      {stage}
      <ReactionFeed />
    </>
  );
}

/** The whole room (pictures and buttons) full screen, or back. */
function useFullscreen(box: RefObject<HTMLElement | null>, onChange: (on: boolean) => void) {
  const [on, setOn] = useState(false);
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => {
    const h = () => {
      const now = !!document.fullscreenElement;
      setOn(now);
      change.current(now);
    };
    document.addEventListener('fullscreenchange', h);
    return () => document.removeEventListener('fullscreenchange', h);
  }, []);
  const can = typeof document !== 'undefined' && !!document.fullscreenEnabled;
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void (box.current?.closest('.room') ?? document.documentElement).requestFullscreen().catch(() => undefined);
  };
  return { can, on, toggle };
}

/** Top right of the stage: picture size, fold the small pictures, full screen, layout. */
export function ViewControls({
  layout,
  setLayout,
  step,
  setStep,
  strip,
  setStrip,
  sizeable,
  foldable,
}: ReturnType<typeof useRoomView> & { sizeable: boolean; /** a big picture with small ones beside it */ foldable: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // Full screen is for watching what is shared: the small pictures fold away, and come back after.
  const full = useFullscreen(box, (on) => setStrip(!on));
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const max = TILE_STEPS.length - 1;
  return (
    <div className="room-view-ctl" ref={box}>
      {sizeable && (
        <div className="room-size" role="group" aria-label="ขนาดภาพ">
          <button type="button" aria-label="ภาพเล็กลง" disabled={step <= 0} onClick={() => setStep(Math.max(0, step - 1))}>
            <ZoomOut size={16} aria-hidden />
          </button>
          <input type="range" min={0} max={max} step={1} value={step} aria-label="ขนาดภาพ" title={step === 0 ? 'พอดีจอ (เห็นทุกคน)' : 'ภาพใหญ่ขึ้น เลื่อนดูคนอื่น'} onChange={(e) => setStep(Number(e.target.value))} />
          <button type="button" aria-label="ภาพใหญ่ขึ้น" disabled={step >= max} onClick={() => setStep(Math.min(max, step + 1))}>
            <ZoomIn size={16} aria-hidden />
          </button>
        </div>
      )}
      {foldable && (
        <button type="button" className="room-layout-btn room-icon-btn" aria-label={strip ? 'ซ่อนภาพผู้เข้าร่วม' : 'แสดงภาพผู้เข้าร่วม'} title={strip ? 'ซ่อนภาพผู้เข้าร่วม' : 'แสดงภาพผู้เข้าร่วม'} aria-pressed={!strip} onClick={() => setStrip(!strip)}>
          {strip ? <PanelLeftClose size={16} aria-hidden /> : <PanelLeftOpen size={16} aria-hidden />}
        </button>
      )}
      {full.can && (
        <button type="button" className="room-layout-btn room-icon-btn" aria-label={full.on ? 'ออกจากเต็มจอ' : 'เต็มจอ'} title={full.on ? 'ออกจากเต็มจอ (Esc)' : 'เต็มจอ'} onClick={full.toggle}>
          {full.on ? <Minimize size={16} aria-hidden /> : <Maximize size={16} aria-hidden />}
        </button>
      )}
      <button type="button" className="room-layout-btn" aria-label="Layout" title="เปลี่ยน Layout" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <LayoutGrid size={16} aria-hidden /> <span className="room-layout-text">Layout</span>
      </button>
      {open && (
        <ul className="room-layout-menu" role="menu" aria-label="เลือก Layout">
          {LAYOUTS.map((l) => (
            <li key={l.id}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={layout === l.id}
                onClick={() => {
                  setLayout(l.id);
                  setOpen(false);
                }}
              >
                <span className="room-layout-check">{layout === l.id && <Check size={15} aria-hidden />}</span>
                {l.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

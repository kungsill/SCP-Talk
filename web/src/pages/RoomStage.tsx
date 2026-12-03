import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CarouselLayout, FocusLayoutContainer, GridLayout, TrackLoop, useSpeakingParticipants, type TrackReferenceOrPlaceholder } from '@livekit/components-react';
import { Track } from 'livekit-client';
import { Check, LayoutGrid, ZoomIn, ZoomOut } from 'lucide-react';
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
  useEffect(() => {
    localStorage.setItem('scp.meet.view', JSON.stringify({ layout, step }));
  }, [layout, step]);
  return { layout, setLayout, step, setStep };
}

/**
 * The pictures of a meeting: everyone in a grid (fitted, or at a chosen size
 * and scrolled), or one big picture (a shared screen, the whiteboard, else
 * whoever spoke last) with the rest small beside or above it.
 */
export function RoomStage({ tracks, layout, step, board }: { tracks: TrackReferenceOrPlaceholder[]; layout: Layout; step: number; board?: ReactNode }) {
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
    stage =
      layout === 'top' ? (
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

/** Top right of the stage: picture size and layout. */
export function ViewControls({ layout, setLayout, step, setStep, sizeable }: ReturnType<typeof useRoomView> & { sizeable: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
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

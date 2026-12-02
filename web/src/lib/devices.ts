// Human-readable reasons for microphone/camera failures. Kept free of the
// media SDK so it can be unit tested.

export type DeviceKind = 'audioinput' | 'videoinput' | 'audiooutput' | string | undefined;

const deviceName = (kind: DeviceKind) => (kind === 'videoinput' ? 'กล้อง' : kind === 'audioinput' ? 'ไมโครโฟน' : 'ไมค์หรือกล้อง');

/** failure: LiveKit MediaDeviceFailure value or a DOMException name. */
export function deviceFailureMessage(failure: string | undefined, kind: DeviceKind): string {
  const name = deviceName(kind);
  switch (failure) {
    case 'NotFound':
    case 'NotFoundError':
    case 'OverconstrainedError':
      return `ไม่พบ${name}ในเครื่องนี้ เข้าร่วมประชุมต่อได้โดยไม่ใช้${name}`;
    case 'PermissionDenied':
    case 'NotAllowedError':
      return `ไม่ได้รับอนุญาตให้ใช้${name} กดไอคอนที่ช่องที่อยู่เว็บเพื่ออนุญาต แล้วลองอีกครั้ง`;
    case 'DeviceInUse':
    case 'NotReadableError':
      return `${name}ถูกโปรแกรมอื่นใช้อยู่ ปิดโปรแกรมนั้น (เช่น Zoom, Teams, LINE) แล้วลองอีกครั้ง`;
    default:
      return `เปิด${name}ไม่ได้ ตรวจสอบการเชื่อมต่ออุปกรณ์แล้วลองอีกครั้ง`;
  }
}

/** Which input devices this browser can see (labels need permission; counts do not). */
export async function availableInputs(): Promise<{ mic: boolean; camera: boolean }> {
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    return { mic: list.some((d) => d.kind === 'audioinput'), camera: list.some((d) => d.kind === 'videoinput') };
  } catch {
    return { mic: true, camera: true }; // unknown: let the browser decide
  }
}

export interface SavedDevices {
  audioDeviceId?: string;
  videoDeviceId?: string;
}

function readJSON(key: string): Record<string, unknown> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

const pickIds = (o: Record<string, unknown>): SavedDevices => ({
  ...(typeof o.audioDeviceId === 'string' && o.audioDeviceId ? { audioDeviceId: o.audioDeviceId } : {}),
  ...(typeof o.videoDeviceId === 'string' && o.videoDeviceId ? { videoDeviceId: o.videoDeviceId } : {}),
});

/** Last chosen microphone/camera. Only device IDs are remembered; mic and
 * camera still start off. In-room changes (LiveKit's own key) win. */
export function loadSavedDevices(): SavedDevices {
  return { ...pickIds(readJSON('scp.devices')), ...pickIds(readJSON('lk-user-choices')) };
}

export function saveDevices(d: SavedDevices) {
  try {
    const ids = pickIds(d as Record<string, unknown>);
    localStorage.setItem('scp.devices', JSON.stringify(ids));
    // Keep LiveKit's in-room record in step so an older choice cannot win.
    const lk = readJSON('lk-user-choices');
    if (Object.keys(lk).length) localStorage.setItem('lk-user-choices', JSON.stringify({ ...lk, ...ids }));
  } catch {
    /* preference only */
  }
}

/**
 * Asks the browser for microphone and camera permission up front, on the page
 * before joining, so turning them on in the meeting later works at once.
 * Opens the devices for a moment and closes them: both still start off.
 * Skips what is already allowed. Returns what was refused, if anything.
 */
export async function askMediaPermission(want: { mic: boolean; camera: boolean }): Promise<'ok' | 'denied'> {
  const md = navigator.mediaDevices;
  if (!md?.getUserMedia || (!want.mic && !want.camera)) return 'ok';
  const state = async (name: string) => {
    try {
      return (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch {
      return 'unknown'; // Firefox and Safari cannot always tell
    }
  };
  const [mic, cam] = await Promise.all([want.mic ? state('microphone') : 'granted', want.camera ? state('camera') : 'granted']);
  if (mic === 'granted' && cam === 'granted') return 'ok';
  if (mic === 'denied' || cam === 'denied') return 'denied';
  if (mic === 'unknown' && cam === 'unknown' && localStorage.getItem('scp.mediaAllowed') === '1') return 'ok';
  try {
    const s = await md.getUserMedia({ audio: want.mic && mic !== 'granted', video: want.camera && cam !== 'granted' });
    s.getTracks().forEach((t) => t.stop());
    localStorage.setItem('scp.mediaAllowed', '1');
    return 'ok';
  } catch (e) {
    return e instanceof DOMException && e.name === 'NotAllowedError' ? 'denied' : 'ok'; // a missing or busy device is handled when it is turned on
  }
}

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

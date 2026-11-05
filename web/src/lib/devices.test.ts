import { describe, expect, it } from 'vitest';
import { deviceFailureMessage } from './devices';

describe('device failure messages', () => {
  it('names the device and the reason', () => {
    expect(deviceFailureMessage('NotFound', 'videoinput')).toContain('ไม่พบกล้อง');
    expect(deviceFailureMessage('NotFoundError', 'audioinput')).toContain('ไม่พบไมโครโฟน');
    expect(deviceFailureMessage('PermissionDenied', 'videoinput')).toContain('ไม่ได้รับอนุญาตให้ใช้กล้อง');
    expect(deviceFailureMessage('DeviceInUse', 'audioinput')).toContain('ไมโครโฟนถูกโปรแกรมอื่นใช้อยู่');
  });
  it('falls back without a known device', () => {
    expect(deviceFailureMessage('Other', undefined)).toContain('ไมค์หรือกล้อง');
  });
});

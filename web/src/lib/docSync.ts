import * as Y from 'yjs';
import { docs } from './docs';
import { subscribe } from './realtime';
import { errorMessage } from './api';

export function encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(out);
}
export function decode(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

/** Durable server updates are pulled after every acknowledgement; an ack never
 * advances the read cursor past concurrent edits from a different client. */
export class DocSync {
  readonly document = new Y.Doc();
  readonly clientId = crypto.randomUUID();
  private cursor = 0;
  private pending: Uint8Array[] = [];
  private pulling: Promise<void> | null = null;
  private sending: Promise<void> | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private off?: () => void;
  private stopped = false;
  text: (() => string) | null = null;
  private indexedCursor = -1;
  status = 'กำลังโหลด…';
  onStatus = (_status: string) => {};
  constructor(
    readonly id: string,
    readonly writable: boolean,
  ) {
    this.document.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote' || !this.writable || this.stopped) return;
      this.pending.push(update);
      this.state('กำลังบันทึก…');
      void this.flush().catch(() => {});
    });
  }
  get dirty() {
    return this.pending.length > 0;
  }
  private state(value: string) {
    this.status = value;
    this.onStatus(value);
  }
  async start() {
    await this.pull();
    this.state('บันทึกแล้ว');
    this.off = subscribe((ev) => {
      if ((ev.data as { docId?: string })?.docId === this.id) void this.pull().catch(() => {});
    });
    this.timer = setInterval(() => {
      void this.flush()
        .then(() => this.pull())
        .catch(() => {});
    }, 1500);
  }
  pull(): Promise<void> {
    if (this.pulling) return this.pulling;
    this.pulling = (async () => {
      try {
        const result = await docs.updates(this.id, this.cursor);
        for (const update of result.updates) Y.applyUpdate(this.document, decode(update.data), 'remote');
        this.cursor = result.lastSeq;
        if (this.writable && this.text && !this.dirty && this.cursor > 0 && this.indexedCursor !== this.cursor) {
          const revision = this.cursor;
          const indexed = await docs.index(this.id, this.text().slice(0, 50000), revision);
          if (indexed.indexed) this.indexedCursor = revision;
        }
      } catch (e) {
        this.state('ซิงก์ไม่สำเร็จ: ' + errorMessage(e));
        throw e;
      }
    })().finally(() => {
      this.pulling = null;
    });
    return this.pulling;
  }
  flush(): Promise<void> {
    if (this.sending) return this.sending;
    this.sending = (async () => {
      try {
        while (this.pending.length) {
          const count = this.pending.length;
          const update = encode(Y.mergeUpdates(this.pending.slice(0, count)));
          if (update.length > 700000) throw Error('การแก้ไขชุดนี้ใหญ่เกินไป กรุณาส่งออกข้อความสำรองก่อนปิดแท็บ');
          await docs.push(this.id, update, this.clientId, (this.text?.() ?? '').slice(0, 50000));
          this.pending.splice(0, count);
          await this.pull();
        }
        this.state('บันทึกแล้ว');
      } catch (e) {
        this.state('ยังไม่บันทึก: ' + errorMessage(e) + ' — อย่าปิดแท็บหรือเปลี่ยนหน้า กำลังลองใหม่');
        throw e;
      }
    })().finally(() => {
      this.sending = null;
    });
    return this.sending;
  }
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.off?.();
    void this.flush()
      .catch(() => {})
      .finally(() => this.document.destroy());
  }
}

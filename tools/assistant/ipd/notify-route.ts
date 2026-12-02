// วางเป็น web/src/app/api/profile/scp-link/route.ts หลังติดตั้ง module และ schema
// ใช้ route wrapper เดิมของ IPD ไม่รับ userId จาก body
import { route } from '@/lib/api';
import { beginScp, confirmScp } from '@/server/scp-notify';
import {forbidden} from '@/lib/errors';
export const GET=route(async()=>({enabled:process.env.SCP_NOTIFY_ENABLED==='true'}));
export const POST = route(async ({ user }) => {if(process.env.SCP_NOTIFY_ENABLED!=='true')throw forbidden('ยังไม่เปิด SCP Notify');return beginScp(user.userId)});
export const PATCH = route(async ({ user }) => {if(process.env.SCP_NOTIFY_ENABLED!=='true')throw forbidden('ยังไม่เปิด SCP Notify');return confirmScp(user.userId)});

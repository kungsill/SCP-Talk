// วาง web/src/app/api/profile/scp-assistant-draft/route.ts
import { z } from 'zod';
import { body, route } from '@/lib/api';
import { confirmScpDraft, readScpDraft } from '@/server/scp-assistant-bridge';
const input=z.object({id:z.string().min(1).max(100),targetStaffId:z.string().max(100).optional(),requesterShiftTypeId:z.string().max(100).optional(),targetDate:z.string().max(10).optional(),targetShiftTypeId:z.string().max(100).optional()});
export const GET=route(async({user,req})=>readScpDraft(user,new URL(req.url).searchParams.get('id')||''));
export const POST=route(async({user,req})=>confirmScpDraft(user,await body(req,input)));

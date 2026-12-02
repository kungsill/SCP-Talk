import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import type { SessionUser } from '@/lib/rbac';
import { fromDateKey, isDateKey, toDateKey } from '@/lib/dates';
import { badRequest, forbidden, notFound } from '@/lib/errors';
import { getPublishedVersion } from '@/server/roster';
import { getMyRequests, saveMyOffRequests } from '@/server/requests';
import { createSwap, createSwapSchema } from '@/server/swaps';
import { isRequestWindowOpen } from '@/server/periods';

type Input = { version:number;operation:string;requestId:string;actor:string;from?:string;to?:string;kind?:string;arguments?:Record<string,string> };
type Args = { periodId:string;date:string;reason:string;baseline:string[];requesterShiftTypeId?:string;targetStaffId?:string;targetDate?:string;targetShiftTypeId?:string };

export function validScpSignature(raw:string, headers:Headers, secret:string, now=Date.now()) {
 const stamp=headers.get('x-scp-timestamp')||'';const nonce=headers.get('x-scp-nonce')||'';const signature=headers.get('x-scp-signature')||'';
 if(secret.length<32||!/^\d{10}$/.test(stamp)||Math.abs(now-Number(stamp)*1000)>120000||!/^[a-f0-9-]{36}$/.test(nonce)||!/^[a-f0-9]{64}$/.test(signature))return false;
 const expected=createHmac('sha256',secret).update(stamp+'\n'+nonce+'\n'+raw).digest();
 return timingSafeEqual(expected,Buffer.from(signature,'hex'));
}
async function actorUser(id:string):Promise<SessionUser>{
 const user=await prisma.user.findUnique({where:{id},include:{staff:true,roles:{include:{role:true}}}});
 if(!user?.isActive||!user.staff?.isActive)throw forbidden('บัญชีพนักงานนี้ไม่มีสิทธิ์');
 return {userId:user.id,username:user.username,displayName:user.displayName,roles:user.roles.map(r=>({code:r.role.code,wardId:r.wardId})),staff:{id:user.staff.id,wardId:user.staff.wardId,category:user.staff.category}};
}
async function periodFor(user:SessionUser,date:string){
 if(!isDateKey(date)||!user.staff)throw badRequest('วันที่หรือเจ้าของบัญชีไม่ถูกต้อง');
 const period=await prisma.rosterPeriod.findUnique({where:{wardId_year_month:{wardId:user.staff.wardId,year:Number(date.slice(0,4)),month:Number(date.slice(5,7))}}});
 if(!period)throw notFound('รอบตารางเวร');return period;
}
export async function handleScpBridge(raw:string,headers:Headers){
 const secret=process.env.SCP_ASSISTANT_BRIDGE_IPD||'';
 if(!validScpSignature(raw,headers,secret))throw forbidden('ลายเซ็นตัวเชื่อมไม่ถูกต้อง');
 const input=JSON.parse(raw) as Input;
 if(input.version!==1||!['roster','prepare','draft-status'].includes(input.operation)||typeof input.actor!=='string'||!input.actor||typeof input.requestId!=='string'||input.requestId.length>80)throw badRequest('คำขอตัวเชื่อมไม่ถูกต้อง');
 const nonce=headers.get('x-scp-nonce')!;
 // คำขอที่เซ็นแล้วใช้ nonce ได้ครั้งเดียว (ลบรหัสหมดอายุ ไม่คืน raw body ใน log)
 await prisma.scpAssistantNonce.deleteMany({where:{expiresAt:{lt:new Date()}}});
 const used=await prisma.scpAssistantNonce.createMany({data:[{nonce,expiresAt:new Date(Date.now()+300000)}],skipDuplicates:true});
 if(used.count!==1)throw forbidden('คำขอนี้ถูกใช้แล้ว');
 const user=await actorUser(input.actor);
 if(input.operation==='draft-status'){
  const draft=await prisma.scpAssistantDraft.findUnique({where:{requestId:input.requestId}});
  if(!draft||draft.userId!==user.userId)throw notFound('ร่างคำขอ');
  return {actor:user.userId,status:draft.status,summary:draft.status==='completed'?'ต้นทางบันทึกคำขอแล้ว กรุณารอผลตามขั้นตอนของ IPD':draft.summary};
 }
 if(input.operation==='roster'){
  if(!input.from||!input.to||!isDateKey(input.from)||!isDateKey(input.to)||input.to<input.from||fromDateKey(input.to).getTime()-fromDateKey(input.from).getTime()>31*86400000)throw badRequest('ช่วงวันที่ไม่ถูกต้อง');
  const start=fromDateKey(input.from),end=fromDateKey(input.to);
  const months=new Map<string,{year:number;month:number}>();
  for(let day=new Date(start);day<=end;day.setUTCDate(day.getUTCDate()+1))months.set(day.getUTCFullYear()+'-'+day.getUTCMonth(),{year:day.getUTCFullYear(),month:day.getUTCMonth()+1});
  const periods=await prisma.rosterPeriod.findMany({where:{wardId:user.staff!.wardId,OR:[...months.values()]}});
  const items=[];
  for(const period of periods){const published=await getPublishedVersion(period.id);if(!published)continue;const rows=await prisma.shiftAssignment.findMany({where:{versionId:published.id,staffId:user.staff!.id,date:{gte:start,lte:end}},include:{shiftType:true},orderBy:{date:'asc'},take:124});
   for(const row of rows)items.push({date:toDateKey(row.date),label:row.shiftType.nameTh,start:row.shiftType.startTime,end:row.shiftType.endTime,status:'ตารางทางการ'});
  }
  return {actor:user.userId,items:items.sort((a,b)=>a.date.localeCompare(b.date)).slice(0,124)};
 }
 if(process.env.SCP_ASSISTANT_ALLOW_REQUESTS!=='true')throw forbidden('ต้นทางยังไม่เปิดให้เตรียมคำขอ');
 if(!['off','swap'].includes(input.kind||''))throw badRequest('ชนิดคำขอไม่ถูกต้อง');
 const arg=input.arguments||{};const period=await periodFor(user,arg.date);
 const baseline=input.kind==='off'?(await getMyRequests(user,period.id)).offDates:[];
 if(input.kind==='off'&&!isRequestWindowOpen(period))throw badRequest('ปิดรับคำขอวัน off แล้ว');
 if(input.kind==='swap'&&!await getPublishedVersion(period.id))throw badRequest('ยังไม่มีตารางทางการให้แลกเวร');
 const args:Args={periodId:period.id,date:arg.date,reason:String(arg.reason||'').slice(0,500),baseline,
  requesterShiftTypeId:arg.requesterShiftTypeId||'',targetStaffId:arg.targetStaffId||'',targetDate:arg.targetDate||'',targetShiftTypeId:arg.targetShiftTypeId||''};
 const summary=['ผู้ขอ: '+user.displayName,input.kind==='off'?'ร่างขอวัน off':'ร่างคำขอแลกเวร','วันที่: '+args.date,args.reason?'เหตุผล: '+args.reason:'',input.kind==='off'?'จะเพิ่มวันดังกล่าวโดยคงคำขอ off เดิม ไม่ใช่วันลาที่อนุมัติ':'ต้องเลือกเพื่อน/เวรและผ่านการตรวจใน IPD อีกครั้ง','ยังไม่ได้บันทึกคำขอ กรุณาตรวจและยืนยันใน IPD'].filter(Boolean).join('\n');
 let draft=await prisma.scpAssistantDraft.findUnique({where:{requestId:input.requestId}});
 if(draft){if(draft.userId!==user.userId||draft.kind!==input.kind)throw forbidden('รหัสร่างนี้เป็นของบัญชีอื่น')}
 else draft=await prisma.scpAssistantDraft.create({data:{requestId:input.requestId,userId:user.userId,kind:input.kind!,arguments:args as unknown as Prisma.InputJsonValue,summary,expiresAt:new Date(Date.now()+900000)}});
 const origin=new URL(process.env.APP_BASE_URL||'');if(origin.protocol!=='https:'&&!(origin.protocol==='http:'&&['127.0.0.1','localhost'].includes(origin.hostname)))throw badRequest('ตั้ง APP_BASE_URL ก่อน');
 return {actor:user.userId,summary:draft.summary,handoffUrl:origin.origin+'/assistant-review?draft='+encodeURIComponent(draft.id),expiresAt:draft.expiresAt.getTime()};
}

export async function readScpDraft(user:SessionUser,id:string){
 const draft=await prisma.scpAssistantDraft.findUnique({where:{id}});if(!draft||draft.userId!==user.userId||!user.staff)throw notFound('ร่างของคุณ');
 const args=draft.arguments as unknown as Args;const fresh=await actorUser(user.userId);if(fresh.staff!.wardId!==user.staff.wardId)throw forbidden();
 const period=await periodFor(fresh,args.date);if(period.id!==args.periodId)throw forbidden();
 let choices:{own:{id:string;label:string}[];peers:{id:string;label:string}[];shifts:{id:string;label:string}[]}={own:[],peers:[],shifts:[]};
 if(draft.kind==='swap'){
  const pub=await getPublishedVersion(args.periodId);if(!pub)throw badRequest('ไม่มีตารางทางการ');
  const [own,peers,shifts]=await Promise.all([
   prisma.shiftAssignment.findMany({where:{versionId:pub.id,staffId:fresh.staff!.id,date:fromDateKey(args.date)},include:{shiftType:true}}),
   prisma.staff.findMany({where:{wardId:fresh.staff!.wardId,category:fresh.staff!.category,isActive:true,id:{not:fresh.staff!.id}},select:{id:true,firstName:true,lastName:true},take:300}),
   prisma.shiftType.findMany({where:{wardId:fresh.staff!.wardId,isActive:true},select:{id:true,nameTh:true}}),
  ]);choices={own:own.map(a=>({id:a.shiftTypeId,label:a.shiftType.nameTh})),peers:peers.map(p=>({id:p.id,label:p.firstName+' '+p.lastName})),shifts:shifts.map(p=>({id:p.id,label:p.nameTh}))};
 }
 return {id:draft.id,summary:draft.summary,kind:draft.kind,status:draft.status,expiresAt:draft.expiresAt.toISOString(),date:args.date,choices};
}

export async function confirmScpDraft(user:SessionUser,input:{id:string;targetStaffId?:string;requesterShiftTypeId?:string;targetDate?:string;targetShiftTypeId?:string}){
 if(process.env.SCP_ASSISTANT_ALLOW_REQUESTS!=='true')throw forbidden('ต้นทางยังไม่เปิดให้บันทึกคำขอจากตัวเชื่อม');
 const review=await readScpDraft(user,input.id);if(review.expiresAt<=new Date().toISOString())throw badRequest('ร่างหมดอายุ กรุณาเตรียมใหม่');
 if(review.status==='completed')return {ok:true,message:'ร่างนี้บันทึกแล้ว ไม่ส่งซ้ำ'};
 const draft=await prisma.scpAssistantDraft.findUniqueOrThrow({where:{id:input.id}});const args=draft.arguments as unknown as Args;
 // Validate missing form selections before consuming the draft. Domain checks still run in the original service.
 const swapInput=draft.kind==='swap'?createSwapSchema.parse({type:'SWAP',periodId:args.periodId,requesterDate:args.date,requesterShiftTypeId:input.requesterShiftTypeId,targetStaffId:input.targetStaffId,targetDate:input.targetDate,targetShiftTypeId:input.targetShiftTypeId,reason:args.reason}):null;
 const claim=await prisma.scpAssistantDraft.updateMany({where:{id:input.id,userId:user.userId,status:'prepared'},data:{status:'processing'}});
 if(claim.count!==1)throw badRequest('กำลังบันทึกหรือร่างต้องให้ผู้ดูแลตรวจ ห้ามส่งซ้ำ');
 try{
  let result:unknown;
  if(draft.kind==='off'){
   // optional argument นี้เพิ่มวันที่ภายใน lock ของ service เดิม ไม่แทนที่ชุดที่อ่านก่อนหน้า
   result=await saveMyOffRequests(user,args.periodId,{dates:[]},undefined,args.date);
  }else{
   result=await createSwap(user,swapInput!);
  }
  await prisma.scpAssistantDraft.update({where:{id:input.id},data:{status:'completed',result:JSON.parse(JSON.stringify(result))}});
  return {ok:true,message:draft.kind==='off'?'บันทึกความต้องการวัน off แล้ว ไม่ใช่วันลาที่อนุมัติ':'ส่งคำขอแลกเวรแล้ว รอคู่แลกและหัวหน้าพิจารณาตามขั้นตอน'};
 }catch(error){await prisma.scpAssistantDraft.update({where:{id:input.id},data:{status:'needs-review'}});throw error}
}

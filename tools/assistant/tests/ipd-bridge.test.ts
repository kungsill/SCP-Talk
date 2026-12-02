import {beforeEach,afterAll,describe,it,expect} from 'vitest';
import {createHmac,randomUUID} from 'node:crypto';
import {prisma} from '@/lib/prisma';
import {handleScpBridge,readScpDraft,confirmScpDraft,validScpSignature} from '@/server/scp-assistant-bridge';
import {seedWorld,dk,dd,type World} from './fixtures';
import {notify} from '@/lib/notify';
import {flushScp} from '@/server/scp-notify';
let world:World;
const key='assistant-ipd-integration-secret-not-production-12345';
function signed(input:Record<string,unknown>){const raw=JSON.stringify({version:1,requestId:randomUUID(),...input});const stamp=String(Math.floor(Date.now()/1000));const nonce=randomUUID();const signature=createHmac('sha256',key).update(stamp+'\n'+nonce+'\n'+raw).digest('hex');return{raw,headers:new Headers({'X-SCP-Timestamp':stamp,'X-SCP-Nonce':nonce,'X-SCP-Signature':signature})}}
async function call(input:Record<string,unknown>){const {raw,headers}=signed(input);return handleScpBridge(raw,headers)}
beforeEach(async()=>{if(!process.env.DATABASE_URL?.includes('127.0.0.1:15444/assistant_test'))throw new Error('Refuse to run on non-test database');world=await seedWorld({rn:4,na:1,rnPerShift:1})});
afterAll(async()=>{await prisma.$disconnect()});

describe('IPD assistant bridge against isolated PostgreSQL',()=>{
 it('checks signature, timestamp, replay and returns only own published shifts',async()=>{
  const version=await prisma.rosterVersion.create({data:{periodId:world.periodId,versionNo:1,status:'PUBLISHED',source:'MANUAL'}});
  await prisma.shiftAssignment.createMany({data:[{versionId:version.id,staffId:world.rn[0].staff!.id,date:dd(world,5),shiftTypeId:world.shift.M},{versionId:version.id,staffId:world.rn[1].staff!.id,date:dd(world,5),shiftTypeId:world.shift.A}]});
  const input=signed({operation:'roster',actor:world.rn[0].userId,from:dk(world,5),to:dk(world,5)});
  expect(validScpSignature(input.raw,input.headers,key)).toBe(true);expect(validScpSignature(input.raw+' ',input.headers,key)).toBe(false);expect(validScpSignature(input.raw,input.headers,key,Date.now()+300000)).toBe(false);
  const result=await handleScpBridge(input.raw,input.headers);expect('items'in result&&result.items.map(i=>i.label)).toEqual(['เช้า']);
  await expect(handleScpBridge(input.raw,input.headers)).rejects.toThrow();
  await expect(call({operation:'roster',actor:'does-not-exist',from:dk(world,5),to:dk(world,5)})).rejects.toThrow();
 });
 it('prepares without writing; owner confirms add-only OFF and preserves concurrent existing requests',async()=>{
  const result=await call({operation:'prepare',actor:world.rn[0].userId,kind:'off',arguments:{date:dk(world,3),reason:'ธุระส่วนตัว'}});
  expect(await prisma.offRequest.count()).toBe(0);expect('handoffUrl'in result).toBe(true);
  const draft=await prisma.scpAssistantDraft.findFirstOrThrow({where:{userId:world.rn[0].userId}});
  process.env.SCP_ASSISTANT_ALLOW_REQUESTS='false';
  await expect(confirmScpDraft(world.rn[0],{id:draft.id})).rejects.toThrow();
  expect(await prisma.offRequest.count()).toBe(0);
  process.env.SCP_ASSISTANT_ALLOW_REQUESTS='true';
  await expect(readScpDraft(world.rn[1],draft.id)).rejects.toThrow();
  await prisma.offRequest.create({data:{staffId:world.rn[0].staff!.id,periodId:world.periodId,date:dd(world,6)}});
  await confirmScpDraft(world.rn[0],{id:draft.id});
  const dates=await prisma.offRequest.findMany({where:{staffId:world.rn[0].staff!.id,status:'ACTIVE'},orderBy:{date:'asc'}});expect(dates.map(d=>d.date.getUTCDate())).toEqual([3,6]);
  expect(await prisma.offRequest.count({where:{staffId:world.rn[1].staff!.id}})).toBe(0);
  await confirmScpDraft(world.rn[0],{id:draft.id});expect(await prisma.offRequest.count()).toBe(2);
  const status=await call({operation:'draft-status',actor:world.rn[0].userId,requestId:draft.requestId});expect(status).toMatchObject({status:'completed'});
 });
 it('keeps closed period rules and rejects a disabled employee',async()=>{
  await prisma.rosterPeriod.update({where:{id:world.periodId},data:{status:'CLOSED',requestClosedAt:new Date()}});
  await expect(call({operation:'prepare',actor:world.rn[0].userId,kind:'off',arguments:{date:dk(world,3)}})).rejects.toThrow();
  await prisma.user.update({where:{id:world.rn[0].userId},data:{isActive:false}});
  await expect(call({operation:'roster',actor:world.rn[0].userId,from:dk(world,3),to:dk(world,3)})).rejects.toThrow();
 });
 it('creates a SWAP request waiting for peer approval and does not modify published assignments',async()=>{
  const version=await prisma.rosterVersion.create({data:{periodId:world.periodId,versionNo:1,status:'PUBLISHED',source:'MANUAL'}});
  await prisma.shiftAssignment.createMany({data:[{versionId:version.id,staffId:world.rn[0].staff!.id,date:dd(world,5),shiftTypeId:world.shift.M},{versionId:version.id,staffId:world.rn[1].staff!.id,date:dd(world,6),shiftTypeId:world.shift.M}]});
  await call({operation:'prepare',actor:world.rn[0].userId,kind:'swap',arguments:{date:dk(world,5),reason:'ขอแลก'}});
  const draft=await prisma.scpAssistantDraft.findFirstOrThrow();expect(await prisma.swapRequest.count()).toBe(0);
  await expect(confirmScpDraft(world.rn[0],{id:draft.id})).rejects.toThrow();
  expect((await prisma.scpAssistantDraft.findUniqueOrThrow({where:{id:draft.id}})).status).toBe('prepared');
  await confirmScpDraft(world.rn[0],{id:draft.id,requesterShiftTypeId:world.shift.M,targetStaffId:world.rn[1].staff!.id,targetDate:dk(world,6),targetShiftTypeId:world.shift.M});
  const swap=await prisma.swapRequest.findFirstOrThrow();expect(swap.status).toBe('PENDING_PEER');
  expect((await prisma.shiftAssignment.findFirstOrThrow({where:{versionId:version.id,staffId:world.rn[0].staff!.id}})).date.getUTCDate()).toBe(5);
 });
 it('queues the normal IPD notification atomically, greets the actual recipient and retries with the same event',async()=>{
  process.env.SCP_NOTIFY_ENABLED='true';process.env.SCP_NOTIFY_URL='https://scp.example.test';process.env.SCP_NOTIFY_TOKEN='scpn_mock_only';
  await prisma.scpNotifyLink.create({data:{userId:world.rn[0].userId,recipientId:'recipient-own'}});
  await notify({userIds:[world.rn[0].userId],type:'ROSTER_PUBLISHED',title:'ตารางเวรใหม่',body:'รายละเอียด\nเวรเช้า',link:'/me/roster'});
  expect(await prisma.notification.count({where:{userId:world.rn[0].userId}})).toBe(1);
  const queued=await prisma.scpNotifyOutbox.findFirstOrThrow();const payload=queued.payload as {body:string;recipientId:string};
  expect(payload.body).toMatch(/^สวัสดีครับ คุณrn1\n/);expect(payload.recipientId).toBe('recipient-own');
  const original=globalThis.fetch;let attempts=0;const sent:string[]=[];
  globalThis.fetch=async(_url,options)=>{sent.push(String(options?.body));attempts++;return new Response(JSON.stringify(attempts===1?{}:{status:'accepted'}),{status:attempts===1?503:202,headers:{'Content-Type':'application/json'}})};
  try{await flushScp();await prisma.scpNotifyOutbox.update({where:{eventId:queued.eventId},data:{nextTry:new Date(0)}});await flushScp();expect(sent[0]).toBe(sent[1]);expect((await prisma.scpNotifyOutbox.findUniqueOrThrow({where:{eventId:queued.eventId}})).state).toBe('sent')}
  finally{globalThis.fetch=original;delete process.env.SCP_NOTIFY_ENABLED}
 });
});

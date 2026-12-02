import { cp, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root=new URL('../../',import.meta.url);
const stage=new URL('.local/ipd-assistant-stage/',root);
await mkdir(stage,{recursive:true});
await cp('C:/test/IPD/web/src',new URL('src/',stage),{recursive:true});
await cp('C:/test/IPD/web/prisma',new URL('prisma/',stage),{recursive:true});
for(const name of ['tsconfig.json','next-env.d.ts'])await copyFile('C:/test/IPD/web/'+name,new URL(name,stage));
const install={
 'scp-assistant-bridge.ts':'src/server/scp-assistant-bridge.ts',
 'bridge-route.ts':'src/app/api/scp-assistant/route.ts',
 'review-route.ts':'src/app/api/profile/scp-assistant-draft/route.ts',
 'ReviewPage.tsx':'src/app/(app)/assistant-review/page.tsx',
 'scp-notify.ts':'src/server/scp-notify.ts',
 'scp-notify-worker.ts':'src/server/scp-notify-worker.ts',
 'notify-route.ts':'src/app/api/profile/scp-link/route.ts',
 'ProfileScpLink.tsx':'src/components/profile-scp-link.tsx',
};
for(const [source,dest]of Object.entries(install)){const target=new URL(dest,stage);await mkdir(new URL('./',target),{recursive:true});await copyFile(new URL('tools/assistant/ipd/'+source,root),target)}
// Add-only OFF must merge inside the existing transaction/lock; never replace a stale snapshot.
const requestsURL=new URL('src/server/requests.ts',stage);
let requests=await readFile(requestsURL,'utf8');
const signature='export async function saveMyOffRequests(user: SessionUser, periodId: string, input: z.infer<typeof offSchema>, ip?: string | null) {';
if(!requests.includes(signature))throw new Error('IPD requests.ts changed: review add-only patch before installation');
requests=requests.replace(signature,'export async function saveMyOffRequests(user: SessionUser, periodId: string, input: z.infer<typeof offSchema>, ip?: string | null, assistantAddDate?: string) {');
const lockLine='    await lockStaffPeriod(tx, periodId, staff.id);';
requests=requests.replace(lockLine,lockLine+`\n    if (assistantAddDate !== undefined) {
      if (!isDateKey(assistantAddDate)) throw badRequest("วันที่ไม่ถูกต้อง");
      const current = await tx.offRequest.findMany({ where: { periodId, staffId: staff.id, status: "ACTIVE" } });
      input = { dates: [...new Set([...current.map(o => toDateKey(o.date)), assistantAddDate])] };
    }`);
await writeFile(requestsURL,requests,'utf8');
const notifyURL=new URL('src/lib/notify.ts',stage);
let notify=await readFile(notifyURL,'utf8');
notify='import { randomUUID } from "node:crypto";\nimport { queueScp } from "@/server/scp-notify";\n'+notify;
const original=`  await tx.notification.createMany({
    data: ids.map((userId) => ({ userId, type: input.type, title: input.title, body: input.body, link: input.link })),
  });`;
// Normalize line endings solely in the staged replacement so the guard is deterministic.
notify=notify.replace(/\r\n/g,'\n');
if(!notify.includes(original))throw new Error('IPD notify.ts changed: review outbox patch');
notify=notify.replace(original,`  const persist = async (db: Tx) => {
    await db.notification.createMany({ data: ids.map(userId => ({ userId, type: input.type, title: input.title, body: input.body, link: input.link })) });
    if (process.env.SCP_NOTIFY_ENABLED === 'true') {
      let url = ''; try { if (input.link) url = new URL(input.link, process.env.APP_BASE_URL).href } catch {}
      await queueScp(db, {userIds: ids, eventId: 'notification:' + randomUUID(), title: input.title.slice(0,120), body: input.body.slice(0,3500), url});
    }
  };
  if (tx === prisma) await prisma.$transaction(persist); else await persist(tx);`);
await writeFile(notifyURL,notify,'utf8');
const instrumentURL=new URL('src/instrumentation.ts',stage);let instrument=await readFile(instrumentURL,'utf8');
if(!instrument.includes('startShiftReminderScheduler();'))throw new Error('IPD instrumentation changed');
instrument=instrument.replace('startShiftReminderScheduler();','startShiftReminderScheduler();\n    const { startScpNotifyWorker } = await import("./server/scp-notify-worker");\n    startScpNotifyWorker();');await writeFile(instrumentURL,instrument,'utf8');
const profileURL=new URL('src/app/(app)/profile/page.tsx',stage);let profile=await readFile(profileURL,'utf8');
const header='<PageHeader title="โปรไฟล์ของฉัน" description="ข้อมูลส่วนตัวและช่องทางติดต่อ" />';
if(!profile.includes(header))throw new Error('IPD profile changed');
profile=profile.replace('import { useEffect','import { ProfileScpLink } from "@/components/profile-scp-link";\nimport { useEffect').replace(header,header+'\n    <ProfileScpLink />');await writeFile(profileURL,profile,'utf8');
let schema=await readFile(new URL('prisma/schema.prisma',stage),'utf8');
schema=schema.replace('provider      = "prisma-client-js"','provider      = "prisma-client-js"\n  output = "../generated/client"');
schema=schema.replace(/binaryTargets\s*=\s*\[[^\]]+\]/,'binaryTargets = ["native"]');
schema+='\n'+await readFile(new URL('tools/assistant/ipd/schema.prisma.txt',root),'utf8');
await writeFile(new URL('prisma/schema.prisma',stage),schema,'utf8');
await mkdir(new URL('prisma/migrations/20261119000100_scp_assistant/',stage),{recursive:true});
await copyFile(new URL('tools/assistant/ipd/migration.sql',root),new URL('prisma/migrations/20261119000100_scp_assistant/migration.sql',stage));
await mkdir(new URL('tests/',stage),{recursive:true});
for(const name of ['ipd-global-setup.ts','ipd-bridge.test.ts','vitest.config.ts'])await copyFile(new URL('tools/assistant/tests/'+name,root),new URL('tests/'+name,stage));
await copyFile('C:/test/IPD/web/tests/integration/fixtures.ts',new URL('tests/fixtures.ts',stage));
const config=JSON.parse(await readFile(new URL('tsconfig.json',stage),'utf8'));
config.compilerOptions.incremental=false;
config.compilerOptions.paths['@prisma/client']=['./generated/client'];
config.exclude=['node_modules','e2e','tests'];
await writeFile(new URL('tsconfig.json',stage),JSON.stringify(config,null,2),'utf8');
console.log('Staged IPD source and bridge in',fileURLToPath(stage));

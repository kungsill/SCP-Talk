import{readFile,writeFile,copyFile,mkdir}from'node:fs/promises';
import{createHash}from'node:crypto';
const root=new URL('../../',import.meta.url);const staging=new URL('.local/assistant-connectors-package/',root);const sha=b=>createHash('sha256').update(b).digest('hex');
const files=[
 'tools/assistant/README.md','tools/assistant/ipd/schema.prisma.txt','tools/assistant/ipd/migration.sql',
 'tools/assistant/ipd/scp-assistant-bridge.ts','tools/assistant/ipd/bridge-route.ts','tools/assistant/ipd/review-route.ts','tools/assistant/ipd/ReviewPage.tsx',
 'tools/assistant/ipd/scp-notify.ts','tools/assistant/ipd/scp-notify-worker.ts','tools/assistant/ipd/notify-route.ts','tools/assistant/ipd/ProfileScpLink.tsx',
 'tools/assistant/refer/scp-assistant.php','tools/assistant/refer/schema.sql',
 'docs/20-assistant-user-guide.md','docs/19-assistant-rollout.md','docs/manual/assistant-operations.html','docs/manual/คู่มือน้องชมพู เวร แจ้งเตือน และคำขอ.pdf',
];
const manifest=[];
for(const file of files){const dest=new URL(file,staging);await mkdir(new URL('./',dest),{recursive:true});await copyFile(new URL(file,root),dest);const content=await readFile(dest);manifest.push({file,sha256:sha(content)})}
for(const file of ['src/server/requests.ts','src/lib/notify.ts','src/instrumentation.ts','src/app/(app)/profile/page.tsx']){
 const content=await readFile(new URL('.local/ipd-assistant-stage/'+file,root));const filename='ipd-reviewed-overlay/web/'+file;const dest=new URL(filename,staging);await mkdir(new URL('./',dest),{recursive:true});await writeFile(dest,content);manifest.push({file:filename,sha256:sha(content)});
}
await writeFile(new URL('ipd-env.example',staging),'SCP_ASSISTANT_BRIDGE_IPD=<RANDOM_SHARED_SECRET_32_PLUS>\nSCP_ASSISTANT_ALLOW_REQUESTS=false\nSCP_NOTIFY_URL=https://talk.kpsnana.com\nSCP_NOTIFY_TOKEN=scpn_REPLACE_WITH_IPD_APP_TOKEN\nSCP_NOTIFY_ENABLED=false\nAPP_BASE_URL=https://YOUR-IPD-ORIGIN\n','utf8');
await writeFile(new URL('scp-env.example',staging),'SCP_ASSISTANT_BRIDGE_IPD=<SAME_IPD_SHARED_SECRET>\nSCP_ASSISTANT_BRIDGE_REFER=<SAME_REFER_SHARED_SECRET>\n','utf8');
await writeFile(new URL('START-HERE.txt',staging),'เปิด docs/manual/คู่มือน้องชมพู เวร แจ้งเตือน และคำขอ.pdf หรืออ่าน tools/assistant/README.md\nชุดนี้ไม่มีกุญแจจริงและไม่ติดตั้งเองเมื่อแตกไฟล์\nตรวจเวอร์ชัน IPD และสำรองก่อนใช้ overlay: ไฟล์เหล่านี้แก้จาก C:/test/IPD ที่ตรวจในรอบนี้\nเพิ่ม schema/migration และทดสอบ staging ก่อนเปิด flag\nRefer เป็น read-only และต้องทดสอบกับ PHP/MySQL ของโฮสต์ก่อนเปิดใช้\n','utf8');
await writeFile(new URL('MANIFEST.json',staging),JSON.stringify(manifest,null,2),'utf8');
console.log('Packaged allowlisted code/docs files:',manifest.length,'; no private settings or .env files included.');

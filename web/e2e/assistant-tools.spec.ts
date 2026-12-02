import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
const key='assistant-e2e-key-not-a-production-secret-123456';
const password='Passw0rd!assistant-tools';

test('pilot admin maps a user; private tools read roster and require explicit draft confirmation',async({browser,request})=>{
 test.setTimeout(120000);
 const bridge=createServer(async(req,res)=>{
  const parts:Buffer[]=[];for await(const part of req)parts.push(Buffer.from(part));const raw=Buffer.concat(parts).toString();
  const stamp=String(req.headers['x-scp-timestamp']);const nonce=String(req.headers['x-scp-nonce']);
  const sig=createHmac('sha256',key).update(stamp+'\n'+nonce+'\n'+raw).digest('hex');
  if(sig!==req.headers['x-scp-signature']){res.writeHead(403).end();return}
  const input=JSON.parse(raw);res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify(input.operation==='roster'?{actor:input.actor,items:[{date:input.from,label:'เวรเช้า',start:'08:00',end:'16:00',status:'ตารางทางการ'}]}:input.operation==='draft-status'?{actor:input.actor,status:'prepared'}:{actor:input.actor,summary:'ร่างของ '+input.actor+'\nวันที่ '+input.arguments.date+'\nยังไม่ได้บันทึกคำขอ',handoffUrl:'http://'+req.headers.host+'/assistant-review?draft='+input.requestId,expiresAt:Date.now()+600000}));
 });await new Promise<void>(resolve=>bridge.listen(0,'127.0.0.1',resolve));const port=(bridge.address() as {port:number}).port;
 try{
  async function register(name:string){const email='tools-'+crypto.randomUUID()+'@e2e.local';const r=await request.post('/api/v1/auth/register',{data:{email,password,displayName:name,platform:'e2e'}});expect(r.ok()).toBeTruthy();const data=await r.json();return{id:data.user.id,email,headers:{Authorization:'Bearer '+data.accessToken}}}
  const admin=await register('ผู้ดูแลกลุ่มทดลอง');const nurse=await register('พยาบาลทดสอบ');
  const org=await(await request.post('/api/v1/orgs',{headers:admin.headers,data:{name:'โรงพยาบาลทดสอบระบบงาน'}})).json();
  await request.post('/api/v1/orgs/join',{headers:nurse.headers,data:{inviteCode:org.inviteCode}});
  await request.post('/api/v1/assistant/enable',{headers:admin.headers,data:{orgId:org.id}});
  await request.put('/api/v1/assistant/access',{headers:admin.headers,data:{orgId:org.id,pilotOnly:true,userIds:[nurse.id]}});
  const response=await request.post('/api/v1/assistant/connectors',{headers:admin.headers,data:{orgId:org.id,kind:'ipd',name:'IPD ทดลอง',baseUrl:'http://127.0.0.1:'+port,keyEnv:'SCP_ASSISTANT_BRIDGE_E2E',enabled:true,allowDrafts:true}});expect(response.ok()).toBeTruthy();const source=await response.json();
  await request.put('/api/v1/assistant/connectors/'+source.id+'/accounts',{headers:admin.headers,data:{userId:nurse.id,externalId:'EMP_UI'}});
  const context=await browser.newContext({viewport:{width:393,height:851},isMobile:true,hasTouch:true});const page=await context.newPage();
  await page.goto('/login?next=/chats');await page.getByLabel('อีเมล').fill(nurse.email);await page.getByLabel('รหัสผ่าน',{exact:true}).fill(password);await page.getByRole('button',{name:'เข้าสู่ระบบ'}).click();
  await page.getByRole('button',{name:/คุยกับน้องชมพู/}).click();
  await page.getByRole('button',{name:'เวรและคำขอของฉัน'}).click();const dialog=page.getByRole('dialog',{name:'เวรและคำขอของฉัน'});
  await dialog.getByLabel('เริ่มวันที่').fill('2026-11-25');await dialog.getByLabel('ถึงวันที่').fill('2026-11-25');
  await dialog.getByRole('button',{name:'ดูเวรของฉันจากต้นทาง'}).click();await expect(dialog).toContainText('เวรเช้า');
  await dialog.getByLabel('เหตุผล').fill('ธุระส่วนตัว');await dialog.getByRole('button',{name:'สร้างร่างคำขอ'}).click();await expect(dialog).toContainText('ร่างของ EMP_UI');
  await expect(dialog.getByRole('link',{name:'เปิด IPD เพื่อตรวจและยืนยันบันทึก'})).toHaveCount(0);
  await dialog.getByRole('button',{name:'ตรวจแล้ว ยืนยันร่างและไปขั้นตอนต้นทาง'}).click();
  await expect(dialog.getByRole('link',{name:'เปิด IPD เพื่อตรวจและยืนยันบันทึก'})).toHaveAttribute('href',/assistant-review\?draft=/);
  if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/assistant-tools-mobile.png'});
  await context.close();
 }finally{await new Promise<void>(resolve=>bridge.close(()=>resolve()))}
});

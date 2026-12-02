import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import path from 'node:path';
const root='C:/SCPTalk';const stage=root+'/.local/ipd-assistant-stage';const folder=root+'/.local/assistant-installation';await mkdir(folder,{recursive:true});
const sha=b=>createHash('sha256').update(b).digest('hex');
async function optional(file){try{return await readFile(file,'utf8')}catch(e){if(e.code!=='ENOENT')throw e;return null}}
function envValue(text,key){const line=(text||'').split(/\r?\n/).find(line=>line.trimStart().startsWith(key+'='));if(!line)return '';return line.trim().slice(key.length+1).replace(/^['"]|['"]$/g,'')}
function addEnv(text,values){let out=text||'';for(const[k,v]of Object.entries(values)){const existing=envValue(out,k);if(existing&&existing!==v)throw new Error('Existing setting differs: '+k);if(!existing)out+='\n'+k+'='+v}return out+'\n'}
const ipdEnv=await readFile('C:/test/IPD/web/.env','utf8');const scpEnv=await readFile('C:/SCPTalk-Server/config/scptalk.env','utf8');
const ipdOrigin=new URL(envValue(ipdEnv,'APP_BASE_URL')).origin;if(!ipdOrigin.startsWith('https://'))throw new Error('Expected HTTPS IPD origin');
const settingsFile=folder+'/private-settings.json';let settings=JSON.parse(await optional(settingsFile)||'null');
if(!settings)settings={org:'ac154bed-4b98-4997-aaf5-831f72894aa3',appID:randomUUID(),appToken:'scpn_'+randomBytes(32).toString('base64url'),ipdKey:envValue(scpEnv,'SCP_ASSISTANT_BRIDGE_IPD')||envValue(ipdEnv,'SCP_ASSISTANT_BRIDGE_IPD')||randomBytes(32).toString('hex'),referKey:envValue(scpEnv,'SCP_ASSISTANT_BRIDGE_REFER')||randomBytes(32).toString('hex'),ipdOrigin};
if(settings.ipdOrigin!==ipdOrigin)throw new Error('IPD origin changed; review settings');
await writeFile(settingsFile,JSON.stringify(settings,null,2),{mode:0o600});
const files=[];
async function add(target,data,group){const current=await optional(target);const source=folder+'/file-'+files.length;await writeFile(source,data,'utf8');files.push({target,source,expected:current===null?null:sha(Buffer.from(current)),sha256:sha(Buffer.from(data)),group})}
const ipdFiles=['src/server/scp-assistant-bridge.ts','src/server/scp-notify.ts','src/server/scp-notify-worker.ts','src/app/api/scp-assistant/route.ts','src/app/api/profile/scp-assistant-draft/route.ts','src/app/api/profile/scp-link/route.ts','src/app/(app)/assistant-review/page.tsx','src/components/profile-scp-link.tsx','src/server/requests.ts','src/lib/notify.ts','src/instrumentation.ts','src/app/(app)/profile/page.tsx'];
for(const f of ipdFiles)await add('C:/test/IPD/web/'+f,await readFile(stage+'/'+f,'utf8'),'ipd');
const originalSchema=await readFile('C:/test/IPD/web/prisma/schema.prisma','utf8');if(originalSchema.includes('model ScpAssistant')||originalSchema.includes('model ScpNotify'))throw new Error('Source already has assistant models; review migration');
await add('C:/test/IPD/web/prisma/schema.prisma',originalSchema+'\n'+await readFile(root+'/tools/assistant/ipd/schema.prisma.txt','utf8'),'ipd');
await add('C:/test/IPD/web/prisma/migrations/20261119000100_scp_assistant/migration.sql',await readFile(root+'/tools/assistant/ipd/migration.sql','utf8'),'ipd');
await add('C:/test/IPD/web/.env',addEnv(ipdEnv,{SCP_ASSISTANT_BRIDGE_IPD:settings.ipdKey,SCP_ASSISTANT_ALLOW_REQUESTS:'false',SCP_NOTIFY_URL:'https://talk.kpsnana.com',SCP_NOTIFY_TOKEN:settings.appToken,SCP_NOTIFY_ENABLED:'false'}),'ipd');
const refer='C:/Users/NANA/Downloads/refer.kpsnana.com/refer.kpsnana.com';
await add(refer+'/api/scp-assistant.php',await readFile(root+'/tools/assistant/refer/scp-assistant.php','utf8'),'refer');
await add(refer+'/scripts/scp-assistant-schema.sql',await readFile(root+'/tools/assistant/refer/schema.sql','utf8'),'refer');
await add(path.dirname(refer)+'/scp-assistant-private.php','<?php\n// Private: keep outside document root; never upload in a public ZIP.\nreturn '+JSON.stringify(settings.referKey)+';\n','refer');
await add('C:/SCPTalk-Server/config/scptalk.env',addEnv(scpEnv,{SCP_ASSISTANT_BRIDGE_IPD:settings.ipdKey,SCP_ASSISTANT_BRIDGE_REFER:settings.referKey}),'scp');
await writeFile(folder+'/plan.json',JSON.stringify({files},null,2),'utf8');
console.log('Prepared installation:',files.map(f=>({group:f.group,target:f.target,existing:f.expected!==null})));console.log('IPD origin:',ipdOrigin,'; private keys prepared without printing.');

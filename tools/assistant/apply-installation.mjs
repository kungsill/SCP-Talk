import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
const root='C:/SCPTalk/.local/assistant-installation';const plan=JSON.parse(await readFile(root+'/plan.json','utf8'));const apply=process.argv.includes('--apply');
const selectedGroups=process.argv.filter(a=>a.startsWith('--group=')).map(a=>a.slice(8));
if(selectedGroups.some(g=>!['scp','ipd','refer'].includes(g)))throw new Error('Unknown install group');
const hash=b=>createHash('sha256').update(b).digest('hex');
const allowed=['C:/test/IPD/web/','C:/Users/NANA/Downloads/refer.kpsnana.com/','C:/SCPTalk-Server/config/'];
const todo=[];
for(const file of plan.files.filter(f=>!selectedGroups.length||selectedGroups.includes(f.group))){const target=path.resolve(file.target).replaceAll('\\','/');if(!allowed.some(base=>target.startsWith(base)))throw new Error('Target escaped allowed source roots');
 let current;try{current=await readFile(target)}catch(e){if(e.code!=='ENOENT')throw e;current=null}
 const present=current===null?null:hash(current);if(present===file.sha256)continue;if(present!==file.expected)throw new Error('Source changed; rebuild/review: '+target);
 const content=await readFile(file.source);if(hash(content)!==file.sha256)throw new Error('Staged content changed');todo.push({...file,target,current,content})}
if(!apply){console.log('Preflight passed; files to install:',todo.length);process.exit(0)}
const backup=root+'/backup-'+new Date().toISOString().replace(/[:.]/g,'-');await mkdir(backup,{recursive:true});const record=[];
for(const[fileIndex,file]of todo.entries()){
 if(file.current!==null){const saved=backup+'/file-'+fileIndex;await writeFile(saved,file.current,{mode:0o600});record.push({target:file.target,backup:saved})}else record.push({target:file.target,backup:null});
}
await writeFile(backup+'/restore-map.json',JSON.stringify(record,null,2),{mode:0o600});
const completed=[];
try{for(const file of todo){await mkdir(path.dirname(file.target),{recursive:true});await copyFile(file.source,file.target);completed.push(file);if(hash(await readFile(file.target))!==file.sha256)throw new Error('Install verification failed')}}catch(error){
 const{unlink}=await import('node:fs/promises');for(const file of completed.reverse()){if(file.current!==null)await writeFile(file.target,file.current);else await unlink(file.target)}throw error;
}
console.log('Installed source/config files:',todo.length,'; backups:',backup);console.log('No IPD/Refer database migrations or running-release changes performed.');

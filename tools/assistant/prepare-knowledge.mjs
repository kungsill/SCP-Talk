import {DatabaseSync} from 'node:sqlite';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {chromium} from '../../web/node_modules/playwright/index.mjs';
const org='ac154bed-4b98-4997-aaf5-831f72894aa3';
const db=new DatabaseSync('C:/SCPTalk-Server/data/scptalk.db',{readOnly:true});
const originals=db.prepare(`SELECT w.id AS space,w.visibility,f.id,f.name,f.storage_key,f.sha256 FROM wiki_spaces w JOIN wiki_space_files s ON s.space_id=w.id JOIN files f ON f.id=s.file_id WHERE w.org_id=? AND w.deleted_at IS NULL AND f.deleted_at IS NULL AND f.mime='application/pdf'`).all(org);db.close();
await mkdir('.local/assistant-knowledge',{recursive:true});
const browser=await chromium.launch({channel:'chrome'});const plan=[];
try{
 const page=await browser.newPage();
 const resources={'pdf.mjs':['text/javascript',await readFile('web/node_modules/pdfjs-dist/build/pdf.mjs')],'worker.mjs':['text/javascript',await readFile('web/node_modules/pdfjs-dist/build/pdf.worker.mjs')]};
 let current;
 await page.route('https://assistant-knowledge.test/**',route=>{const key=new URL(route.request().url()).pathname.slice(1);const data=key==='source.pdf'?['application/pdf',current]:resources[key];return route.fulfill(data?{contentType:data[0],body:data[1]}:{contentType:'text/html',body:'<main></main>'})});
 await page.goto('https://assistant-knowledge.test/');
 for(const file of originals){
  current=await readFile('C:/SCPTalk-Server/data/files/'+file.storage_key);if(createHash('sha256').update(current).digest('hex')!==file.sha256)throw new Error('Source file hash mismatch');
  const text=await page.evaluate(async()=>{const pdfjs=await import('/pdf.mjs');pdfjs.GlobalWorkerOptions.workerSrc='/worker.mjs';const doc=await pdfjs.getDocument('/source.pdf').promise;let text='';for(let n=1;n<=doc.numPages;n++){const p=await doc.getPage(n);for(const item of (await p.getTextContent()).items){if('str'in item)text+=item.str+(item.hasEOL?'\n':' ')}}await doc.destroy();return text});
  if(text.trim().length<100)throw new Error('PDF text missing');
  const document={sourceFile:file.id,sourceSpace:file.space,sourceVisibility:file.visibility,sha256:file.sha256,title:file.name.replace(/\.pdf$/i,''),audience:file.visibility==='org_view'||file.visibility==='org_edit'?'org':'admins',text};
  plan.push(document);console.log('Prepared knowledge:',document.title,'audience:',document.audience,'characters:',text.length);
 }
}finally{await browser.close()}
await writeFile('.local/assistant-knowledge/plan.json',JSON.stringify({org,documents:plan},null,2),'utf8');

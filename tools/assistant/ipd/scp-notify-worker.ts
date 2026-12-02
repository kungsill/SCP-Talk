import {flushScp} from './scp-notify';
const state=globalThis as typeof globalThis & {scpNotifyWorkerStarted?:boolean};
export function startScpNotifyWorker(){
 if(state.scpNotifyWorkerStarted||process.env.SCP_NOTIFY_ENABLED!=='true')return;
 state.scpNotifyWorkerStarted=true;let busy=false;
 const run=async()=>{if(busy)return;busy=true;try{await flushScp()}catch{console.error('[SCP Notify] worker failed; check configuration/database')}finally{busy=false}};
 const first=setTimeout(()=>void run(),5000);first.unref();
 const timer=setInterval(()=>void run(),60000);timer.unref();
}

import { request } from './api';
export interface Connector { id: string; orgId: string; kind: 'ipd'|'refer'; name: string; baseUrl: string; keyEnv: string; enabled: boolean; allowDrafts: boolean; configured: boolean; linked: boolean; notifyAppId?:string }
export interface AssistantDraft { id: string; kind: string; summary: string; status: string; expiresAt: number }
export interface RosterItem { date: string; label: string; start: string; end: string; status: string }
const base='/api/v1/assistant';
export const assistantTools = {
 access: (orgId: string)=>request<{pilotOnly:boolean;userIds:string[]}>('GET',base+'/access?orgId='+encodeURIComponent(orgId)),
 setAccess: (orgId: string,pilotOnly:boolean,userIds:string[])=>request('PUT',base+'/access',{orgId,pilotOnly,userIds}),
 connectors: (orgId:string)=>request<Connector[]>('GET',base+'/connectors?orgId='+encodeURIComponent(orgId)),
 saveConnector: (input:Partial<Connector>)=>request('POST',base+'/connectors',input),
 accounts: (id:string)=>request<{userId:string;externalId:string;verifiedAt:number}[]>('GET',base+'/connectors/'+encodeURIComponent(id)+'/accounts'),
 account: (id:string,userId:string,externalId:string,remove=false)=>request('PUT',base+'/connectors/'+encodeURIComponent(id)+'/accounts',{userId,externalId,remove}),
 roster: (orgId:string,connectorId:string,from:string,to:string)=>request<{items:RosterItem[]}>('POST',base+'/roster',{orgId,connectorId,from,to}),
 drafts: (orgId:string)=>request<AssistantDraft[]>('GET',base+'/drafts?orgId='+encodeURIComponent(orgId)),
 prepare: (orgId:string,connectorId:string,kind:string,args:Record<string,string>)=>request<AssistantDraft>('POST',base+'/drafts',{orgId,connectorId,kind,arguments:args}),
 confirm: (id:string)=>request<{handoffUrl:string;message:string}>('POST',base+'/drafts/'+encodeURIComponent(id)+'/confirm',{}),
 cancel: (id:string)=>request('DELETE',base+'/drafts/'+encodeURIComponent(id)),
 routes: (orgId:string)=>request<{appId:string;name:string;toAssistant:boolean}[]>('GET',base+'/notify-routes?orgId='+encodeURIComponent(orgId)),
 route: (orgId:string,appId:string,toAssistant:boolean)=>request('PUT',base+'/notify-routes',{orgId,appId,toAssistant}),
};

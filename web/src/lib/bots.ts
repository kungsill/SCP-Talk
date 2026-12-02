import { authedFetch, request, type Message } from './api';
export interface BotAction { label: string; type: 'link' | 'reply'; url?: string; reply?: string; keyword?: string }
export interface ChatBot { id: string; appId: string; userId: string; name: string; description: string; welcome: string; actions: BotAction[]; enabled: boolean; avatarFileId: string | null; origin: string }
export type BotInput = Pick<ChatBot, 'appId' | 'name' | 'description' | 'welcome' | 'actions' | 'enabled'>;
export const bots = {
  list: (orgId: string) => request<ChatBot[]>('GET', '/api/v1/bots?orgId=' + encodeURIComponent(orgId)),
  save: (input: BotInput, id?: string) => request<ChatBot>(id ? 'PUT' : 'POST', '/api/v1/bots' + (id ? '/' + encodeURIComponent(id) : ''), input),
  remove: (id: string) => request<null>('DELETE', '/api/v1/bots/' + encodeURIComponent(id)),
  open: (id: string) => request<{ conversationId: string }>('POST', '/api/v1/bots/' + encodeURIComponent(id) + '/open'),
  action: (conversationId: string, index: number, clientMsgId: string) => request<Message>('POST', `/api/v1/conversations/${encodeURIComponent(conversationId)}/bot-actions/${index}`, { clientMsgId }),
  async avatar(id: string, image: Blob) {
    const r = await authedFetch('/api/v1/bots/' + encodeURIComponent(id) + '/avatar', { method: 'POST', headers: { 'Content-Type': image.type }, body: image });
    const result = await r.json(); if (!r.ok) throw new Error(result.error?.message || 'เปลี่ยนรูปบอตไม่สำเร็จ'); return result as { avatarFileId: string };
  },
};

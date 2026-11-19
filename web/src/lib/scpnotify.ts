import { request } from './api';

export interface NotifyApp { id: string; orgId: string; name: string; origin: string; createdAt: number; revoked: boolean; subscribers: number; deliveries: number; lastSentAt: number | null }
export interface NotifySubscription { id: string; name: string; origin: string; createdAt: number }
export const scpNotify = {
  apps: (orgId: string) => request<NotifyApp[]>('GET', '/api/v1/notify/apps?orgId=' + encodeURIComponent(orgId)),
  create: (orgId: string, name: string, origin: string) => request<{ app: NotifyApp; token: string }>('POST', '/api/v1/notify/apps', { orgId, name, origin }),
  revokeApp: (id: string) => request<null>('DELETE', '/api/v1/notify/apps/' + encodeURIComponent(id)),
  rotate: (id: string) => request<{ token: string }>('POST', '/api/v1/notify/apps/' + encodeURIComponent(id) + '/rotate-token'),
  test: (id: string) => request<{ notificationId: string }>('POST', '/api/v1/notify/apps/' + encodeURIComponent(id) + '/test'),
  subscriptions: () => request<NotifySubscription[]>('GET', '/api/v1/notify/subscriptions'),
  unsubscribe: (id: string) => request<null>('DELETE', '/api/v1/notify/subscriptions/' + encodeURIComponent(id)),
  inspect: (code: string) => request<{ name: string; origin: string; externalId: string }>('GET', '/api/v1/notify/consent/' + encodeURIComponent(code)),
  approve: (code: string) => request<null>('POST', '/api/v1/notify/consent/' + encodeURIComponent(code)),
};

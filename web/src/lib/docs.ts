import { request } from './api';
export type Visibility = 'org_edit' | 'org_view' | 'private';
export interface DocumentInfo {
  id: string;
  orgId: string;
  title: string;
  visibility: Visibility;
  spaceId: string | null;
  parentId: string | null;
  sort: number;
  role: 'viewer' | 'editor' | 'owner';
  creatorName: string;
  updatedAt: number;
  snippet?: string;
}
export interface DocMember {
  userId: string;
  displayName: string;
  role: string;
}
export interface Space {
  id: string;
  orgId: string;
  name: string;
  description: string;
  visibility: Visibility;
  role: 'viewer' | 'editor' | 'manager';
  pages: number;
}
export interface PageNode {
  id: string;
  title: string;
  parentId: string | null;
  sort: number;
  updatedAt: number;
}
export interface Version {
  id: string;
  label: string;
  title: string;
  createdBy: string;
  createdAt: number;
}
export interface Comment {
  id: string;
  by: string;
  quote: string;
  body: string;
  resolved: boolean;
  createdAt: number;
}
const path = (id: string) => '/api/v1/docs/' + encodeURIComponent(id);
export const docs = {
  index: (id: string, text: string, upTo: number) =>
    request<{ indexed: boolean }>('POST', path(id) + '/search-index', { text, upTo }),
  list: (orgId: string, q = '', spaceId = '') =>
    request<DocumentInfo[]>('GET', '/api/v1/docs?' + new URLSearchParams({ orgId, q, spaceId })),
  create: (input: { orgId: string; title: string; visibility?: Visibility; spaceId?: string; parentId?: string }) =>
    request<{ doc: DocumentInfo }>('POST', '/api/v1/docs', input),
  get: (id: string) => request<{ doc: DocumentInfo; members: DocMember[]; lastSeq: number }>('GET', path(id)),
  update: (id: string, input: { title?: string; visibility?: Visibility; parentId?: string; sort?: number }) =>
    request<{ doc: DocumentInfo }>('PATCH', path(id), input),
  remove: (id: string) => request<null>('DELETE', path(id)),
  members: (id: string, members: { userId: string; role: string }[]) => request('PUT', path(id) + '/members', members),
  updates: (id: string, after: number) =>
    request<{ updates: { seq: number; data: string }[]; lastSeq: number }>('GET', path(id) + '/updates?after=' + after),
  push: (id: string, update: string, clientId: string, text: string) =>
    request<{ seq: number }>('POST', path(id) + '/updates', { update, clientId, text }),
  presence: (id: string, clientId: string, leave = false) =>
    request<{ userId: string; displayName: string }[]>('POST', path(id) + '/presence', { clientId, leave }),
  versions: (id: string) => request<Version[]>('GET', path(id) + '/versions'),
  version: (id: string, vid: string) =>
    request<{ state: string; title: string }>('GET', path(id) + '/versions/' + encodeURIComponent(vid)),
  saveVersion: (id: string, state: string, label: string) => request('POST', path(id) + '/versions', { state, label }),
  comments: (id: string) => request<Comment[]>('GET', path(id) + '/comments'),
  comment: (id: string, body: string, quote: string) => request<Comment[]>('POST', path(id) + '/comments', { body, quote }),
  resolve: (id: string, cid: string, resolved: boolean) =>
    request('PATCH', path(id) + '/comments/' + encodeURIComponent(cid), { resolved }),
  spaces: (orgId: string) => request<Space[]>('GET', '/api/v1/wiki/spaces?orgId=' + encodeURIComponent(orgId)),
  space: (id: string) =>
    request<{ space: Space; pages: PageNode[]; members: DocMember[] }>('GET', '/api/v1/wiki/spaces/' + encodeURIComponent(id)),
  createSpace: (orgId: string, name: string, visibility: Visibility) =>
    request<{ space: Space }>('POST', '/api/v1/wiki/spaces', { orgId, name, visibility }),
  updateSpace: (id: string, input: { name?: string; visibility?: Visibility; members?: { userId: string; role: string }[] }) =>
    request('PATCH', '/api/v1/wiki/spaces/' + encodeURIComponent(id), input),
  removeSpace: (id: string) => request('DELETE', '/api/v1/wiki/spaces/' + encodeURIComponent(id)),
};

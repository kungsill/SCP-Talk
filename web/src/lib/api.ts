// API client for the SCP Talk Go server. The page and API share one origin.
// The access token lives only in memory; the refresh token is an HttpOnly
// cookie that page scripts cannot read.

import { filenameFromDisposition } from './office';

export interface User {
  id: string;
  email: string;
  displayName: string;
  title: string;
  phone?: string;
  avatarFileId?: string | null;
  /** Still on the temporary password from the staff import. */
  mustChangePassword?: boolean;
  /** System-wide account manager (set on the server only). */
  superadmin?: boolean;
  /** The terms/privacy version this person accepted, and when. */
  termsVersion?: string;
  termsAcceptedAt?: number;
}

export interface AdminUser {
  id: string;
  displayName: string;
  email: string;
  title: string;
  disabled: boolean;
  superadmin: boolean;
  managed: boolean;
  mustChangePassword: boolean;
  createdAt: number;
}

export interface AdminSummary {
  total: number;
  active: number;
  disabled: number;
  mustChange: number;
  superadmins: number;
}

export interface AuditEntry {
  id: string;
  orgName: string | null;
  actorId: string | null;
  actorName: string | null;
  action: string;
  target: string;
  targetName: string | null;
  detail: string;
  ip: string;
  createdAt: number;
}

export interface Org {
  id: string;
  name: string;
  myRole: string;
  memberCount: number;
  inviteCode?: string; // admins and owners only
}

export interface Member {
  userId: string;
  displayName: string;
  email: string;
  title: string;
  role: string;
  departmentName?: string | null;
  departmentId?: string | null;
  phone?: string;
  avatarFileId?: string | null;
  /** Created by the org's staff import: HRD may reset its password. */
  managed?: boolean;
  /** User id in BACKoffice / the fingerprint scanner ('' when not set). */
  backofficeId?: string;
}

export interface Participant {
  userId: string;
  displayName: string;
  response: 'pending' | 'accepted' | 'declined' | 'tentative' | string;
  role: 'member' | 'cohost' | string;
  avatarFileId?: string;
}

export interface LobbyEntry {
  userId: string;
  displayName: string;
  requestedAt: number;
  /** From outside the organization, through the guest link. */
  guest?: boolean;
}

/** Guest access to one meeting (hosts). */
export interface GuestLink {
  enabled: boolean;
  /** Guests with the link come straight in, without a host letting them in. */
  autoAdmit?: boolean;
  token?: string;
  /** On the server's public address (works from outside even if this page was opened on the LAN). */
  url?: string;
  waiting: number;
  admitted: number;
}

export const guestLinkUrl = (token: string) => `${location.origin}/g/${token}`;

export interface GuestMeetingInfo {
  title: string;
  orgName: string;
  organizer: string;
  startAt: number;
  endAt: number;
  state: 'open' | 'not_yet' | 'ended' | 'cancelled';
  /** People's browsers turn speech into text for this meeting. */
  transcribe?: boolean;
  /** Someone invited has their own AI app connected; only then is speech transcribed. */
  aiLinked?: boolean;
}

/** Public calls for a guest: no sign-in, no cookies. */
export const guestApi = {
  async info(token: string): Promise<GuestMeetingInfo> {
    return (await parse(await fetch(`/api/v1/guest/meetings/${encodeURIComponent(token)}`, { credentials: 'omit' }))) as GuestMeetingInfo;
  },
  async join(token: string, body: { name?: string; guestId?: string; secret?: string }): Promise<(JoinGrant & { name: string; guestId?: string; secret?: string }) | { status: 'waiting'; guestId: string; secret: string }> {
    const resp = await fetch(`/api/v1/guest/meetings/${encodeURIComponent(token)}/join`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await parse(resp)) as (JoinGrant & { name: string }) | { status: 'waiting'; guestId: string; secret: string };
  },
  async say(token: string, body: { guestId: string; secret: string; text: string; at: number }): Promise<void> {
    const resp = await fetch(`/api/v1/guest/meetings/${encodeURIComponent(token)}/transcript`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (resp.status !== 204) await parse(resp);
  },
};

export interface RoomSettings {
  lobbyEnabled?: boolean;
  locked?: boolean;
  screenShare?: 'all' | 'hosts';
  transcribe?: boolean;
}

/** Organizer or co-host. */
export function isMeetingHost(m: Meeting, uid: string | undefined): boolean {
  if (!uid) return false;
  return m.organizerId === uid || m.participants.some((p) => p.userId === uid && p.role === 'cohost');
}

export interface Meeting {
  id: string;
  orgId: string;
  organizerId: string;
  organizerName: string;
  title: string;
  description: string;
  location: string;
  onlineUrl: string;
  startAt: number;
  endAt: number;
  status: 'scheduled' | 'cancelled' | string;
  roomClosed: boolean;
  lobbyEnabled: boolean;
  locked: boolean;
  screenShare: 'all' | 'hosts';
  /** People's browsers turn speech into text for the meeting record (organizer can switch off). */
  transcribe: boolean;
  /** Someone invited has their own AI app connected (/mcp); until then nothing is transcribed and the room says nothing about it. */
  aiLinked?: boolean;
  myResponse: string;
  participants: Participant[];
}

export interface TranscriptLine {
  at: number;
  speaker: string;
  guest?: boolean;
  text: string;
}

export interface MeetingSummary {
  text: string;
  authorName: string;
  /** web, or mcp:<AI app name> */
  via: string;
  updatedAt: number;
}

export interface MeetingTranscript {
  transcribe: boolean;
  lines: TranscriptLine[];
  summary: MeetingSummary | null;
}

export interface AIConnection {
  id: string;
  clientName: string;
  createdAt: number;
  lastUsedAt?: number;
}

export interface MeetingInput {
  orgId?: string;
  title?: string;
  description?: string;
  location?: string;
  startAt?: number;
  endAt?: number;
  participantIds?: string[];
  lobbyEnabled?: boolean;
  /** The whole set of co-hosts (invited people who share the host controls). */
  cohostIds?: string[];
}

export interface JoinGrant {
  serverUrl: string;
  token: string;
  room: string;
  identity: string;
  expiresAt: number;
}

export interface Attendance {
  userId: string;
  displayName: string;
  joinedAt: number;
  leftAt: number | null;
}

/** A group chat whose members follow the organization or a department. */
export interface AutoGroup {
  id: string;
  name: string;
  scope: 'org' | 'dept';
  departmentId?: string;
  members: number;
  iAmIn: boolean;
  createdAt: number;
  scopeLabel: string;
  deptMissing?: boolean;
}

export interface ServerInfo {
  name: string;
  version: string;
  /** Canonical public address, including when the app is opened over the LAN. */
  webUrl?: string;
  /** false when the approvals feature is switched off on the server. */
  approvals?: boolean;
  /** The online-training system is connected (knowledge base). */
  training?: boolean;
  /** Sign-in with ThaID (DOPA digital ID) is set up on the server. */
  thaid?: boolean;
  /** The meetings-only site's address ('' when there is none). */
  meetingUrl?: string;
  /** Which site this page was opened as. */
  site?: 'talk' | 'meeting';
  meetingConfigured: boolean;
  registrationMode: string;
  /** SCP Office apps the server has (word, grid, deck, pdf). */
  officeApps?: string[];
  /** GIF search through GIPHY is set up on the server. */
  gifSearch?: boolean;
  /** Largest file the server takes, in bytes. */
  maxUploadBytes?: number;
  /** Terms/privacy version everyone must accept ('' = not asked). */
  termsVersion?: string;
}

interface SessionResponse {
  accessToken: string;
  expiresAt: number;
  sessionId: string;
  user: User;
  next?: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

type Listener = (user: User | null) => void;

let accessToken: string | null = null;
let accessExpiresAt = 0;
let currentUser: User | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<Listener>();

export function onAuthChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setSession(s: SessionResponse | null) {
  accessToken = s?.accessToken ?? null;
  accessExpiresAt = s?.expiresAt ?? 0;
  currentUser = s?.user ?? null;
  listeners.forEach((l) => l(currentUser));
}

export function getUser(): User | null {
  return currentUser;
}

/** Changes the signed-in user's password and refreshes who they are. */
export async function changePassword(currentPassword: string, newPassword: string): Promise<User> {
  await request<void>('POST', '/api/v1/me/password', { currentPassword, newPassword });
  currentUser = await request<User>('GET', '/api/v1/me');
  listeners.forEach((l) => l(currentUser));
  return currentUser;
}

/** Updates my name, title or phone and tells every page. */
/** I accept the terms of use and privacy notice (this version). */
export async function acceptTerms(version: string): Promise<User> {
  currentUser = await request<User>('POST', '/api/v1/me/terms', { version });
  listeners.forEach((l) => l(currentUser));
  return currentUser;
}

export async function updateProfile(patch: { displayName?: string; title?: string; phone?: string }): Promise<User> {
  currentUser = await request<User>('PATCH', '/api/v1/me', patch);
  listeners.forEach((l) => l(currentUser));
  return currentUser;
}

/** Uploads my profile picture (already cropped and shrunk by the browser). */
export async function setAvatar(image: Blob): Promise<User> {
  const resp = await authedFetch('/api/v1/me/avatar', { method: 'POST', headers: { 'Content-Type': image.type || 'image/jpeg' }, body: image });
  currentUser = (await parse(resp)) as User;
  listeners.forEach((l) => l(currentUser));
  return currentUser;
}

export async function removeAvatar(): Promise<User> {
  currentUser = await request<User>('DELETE', '/api/v1/me/avatar');
  listeners.forEach((l) => l(currentUser));
  return currentUser;
}

// Pictures are fetched with the access token and kept for this page's life.
// The file id is in the address, so a new picture is never served from the
// browser's cache of the old one (the server lets it keep pictures a day).
const avatarCache = new Map<string, Promise<string>>();
export function avatarUrl(userId: string, fileId: string): Promise<string> {
  const key = userId + ':' + fileId;
  let p = avatarCache.get(key);
  if (!p) {
    p = authedFetch(`/api/v1/users/${encodeURIComponent(userId)}/avatar?v=${encodeURIComponent(fileId)}`).then(async (r) => {
      if (!r.ok) throw new Error('no avatar');
      return URL.createObjectURL(await r.blob());
    });
    p.catch(() => avatarCache.delete(key));
    avatarCache.set(key, p);
  }
  return p;
}

export interface DeviceSession {
  id: string;
  deviceName: string;
  platform: string;
  ip: string;
  createdAt: number;
  lastUsedAt: number;
  current: boolean;
}

export const me = {
  sessions: () => request<DeviceSession[]>('GET', '/api/v1/me/sessions'),
  revokeSession: (id: string) => request<null>('DELETE', `/api/v1/me/sessions/${encodeURIComponent(id)}`),
  security: () => request<{ mfaEnabled: boolean; smsConfigured: boolean; verifiedPhone: string }>('GET', '/api/v1/me/security'),
};

async function parse(resp: Response): Promise<unknown> {
  if (resp.status === 204) return null;
  const text = await resp.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!resp.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(resp.status, err?.code ?? 'http_' + resp.status, err?.message ?? 'เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ (' + resp.status + ')');
  }
  return body;
}

async function webAuth(path: string, body?: unknown): Promise<SessionResponse> {
  const resp = await fetch('/api/v1/auth/web/' + path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-SCP-Web': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await parse(resp)) as SessionResponse;
}

/** Restores a session from the refresh cookie. Single-flight. */
export function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = webAuth('refresh')
      .then((s) => {
        setSession(s);
        return true;
      })
      .catch((e) => {
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setSession(null);
        return false;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

export async function login(email: string, password: string, code?: string): Promise<User> {
  const s = await webAuth('login', { email, password, code: code ?? '' });
  setSession(s);
  return s.user;
}

export async function register(input: { email: string; password: string; displayName: string; inviteCode: string }): Promise<User> {
  const s = await webAuth('register', input);
  setSession(s);
  return s.user;
}

/** Exchanges a one-time code from the app for a web session; returns the target path. */
export async function exchangeHandoff(code: string): Promise<string> {
  const s = await webAuth('handoff', { code });
  setSession(s);
  return s.next || '/';
}

export async function logout(): Promise<void> {
  try {
    await webAuth('logout');
  } finally {
    setSession(null);
  }
}

export async function request<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
  // Refresh shortly before expiry so long meetings never hit a stale token.
  if (accessToken && Date.now() > accessExpiresAt - 30_000) await refreshSession();
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers['Authorization'] = 'Bearer ' + accessToken;
  const resp = await fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (resp.status === 401 && !retried && (await refreshSession())) {
    return request<T>(method, path, body, true);
  }
  return (await parse(resp)) as T;
}

/** A current access token (refreshed when close to expiry), e.g. for the WebSocket. */
export async function freshAccessToken(): Promise<string | null> {
  if (!accessToken || Date.now() > accessExpiresAt - 30_000) await refreshSession();
  return accessToken;
}

/** Authenticated raw fetch for uploads and file downloads. */
export async function authedFetch(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
  const token = await freshAccessToken();
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', 'Bearer ' + token);
  const resp = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  if (resp.status === 401 && !retried && (await refreshSession())) return authedFetch(path, init, true);
  return resp;
}

export interface FileInfo {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** A video's thumbnail picture (file id). */
  thumbId?: string;
}

/** Uploads a chat file and reports progress (0..1), for big videos on 4G. */
export async function uploadWithProgress(conversationId: string, file: File, onProgress: (p: number) => void, retried = false): Promise<FileInfo> {
  const token = await freshAccessToken();
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/v1/files?conversationId=${encodeURIComponent(conversationId)}`);
    if (token) x.setRequestHeader('Authorization', 'Bearer ' + token);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => resolve({ status: x.status, body: x.responseText });
    x.onerror = () => reject(new Error('อัปโหลดไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่'));
    x.send(form);
  });
  if (res.status === 401 && !retried && (await refreshSession())) return uploadWithProgress(conversationId, file, onProgress, true);
  let body: unknown = null;
  try {
    body = JSON.parse(res.body);
  } catch {
    /* not JSON */
  }
  if (res.status >= 300) {
    const msg = (body as { error?: { message?: string } } | null)?.error?.message;
    throw new Error(res.status === 413 ? 'ไฟล์มีขนาดใหญ่เกินกำหนด' : msg || 'อัปโหลดไม่สำเร็จ');
  }
  return body as FileInfo;
}

export interface Message {
  id: string;
  conversationId: string;
  seq: number;
  senderId: string | null;
  senderName: string;
  clientMsgId: string | null;
  /** sticker: body is the sticker id, e.g. "noto/1f602". */
  type: 'text' | 'image' | 'file' | 'sticker' | 'system' | string;
  body: string;
  file: FileInfo | null;
  replyTo: string | null;
  createdAt: number;
  recalled: boolean;
  ding: boolean;
  forwardedFrom: string;
  expiresAt: number | null;
  editedAt: number | null;
  mentions: string[]; // user ids, or "all"
  /** A poll shown by this message. */
  pollId?: string;
  reactions?: { emoji: string; userIds: string[] }[];
  botActions?: import('./bots').BotAction[];
}

export interface ConversationMember {
  userId: string;
  displayName: string;
  role: string;
  avatarFileId?: string;
  /** How far this person has read (message seq). */
  lastReadSeq?: number;
}

export interface Conversation {
  id: string;
  type: 'direct' | 'group' | string;
  orgId: string | null;
  name: string;
  peerId?: string;
  peerAvatarFileId?: string;
  lastSeq: number;
  lastReadSeq: number;
  unread: number;
  muted: boolean;
  myRole: string;
  memberCount: number;
  updatedAt: number;
  lastMessage: Message | null;
  members?: ConversationMember[];
  secret: boolean;
  retentionSeconds: number;
  bot?: import('./bots').ChatBot;
  /** A private room with น้องชมพู (the AI assistant). */
  assistant?: boolean;
}

/** Duty (from clocking in) or app presence of a person. */
export interface Presence {
  status: 'on_duty' | 'off_duty' | 'online' | 'offline';
  since?: number;
  /** The app is open, whatever the duty status. */
  online?: boolean;
  /** "Do not disturb" or "in a meeting": nothing notifies them. */
  quiet?: 'dnd' | 'meeting';
  quietUntil?: number;
}

export interface Poll {
  id: string;
  conversationId: string;
  question: string;
  multiple: boolean;
  anonymous: boolean;
  closed: boolean;
  creator: BoardUser;
  voters: number;
  canClose: boolean;
  options: { id: string; text: string; count: number; mine: boolean; voters?: BoardUser[] }[];
}

export interface BoardUser {
  id: string;
  name: string;
}
export interface ChatNote {
  id: string;
  author: BoardUser;
  body: string;
  files: string[];
  createdAt: number;
  updatedAt: number;
  comments: { id: string; author: BoardUser; body: string; createdAt: number }[];
}
export interface ChatAlbum {
  id: string;
  name: string;
  createdBy: BoardUser;
  count: number;
  cover: string | null;
  updatedAt: number;
}
export interface AlbumPhoto {
  fileId: string;
  addedBy: BoardUser;
  addedAt: number;
}
export interface ChatMedia {
  messageId: string;
  seq: number;
  fileId?: string;
  name?: string;
  mime?: string;
  size?: number;
  url?: string;
  sender: string;
  at: number;
}

export const chat = {
  list: () => request<Conversation[]>('GET', '/api/v1/conversations'),
  get: (id: string) => request<Conversation>('GET', `/api/v1/conversations/${encodeURIComponent(id)}`),
  messages: (id: string, opts: { before?: number; after?: number; limit?: number } = {}) => {
    const q = new URLSearchParams({ limit: String(opts.limit ?? 50) });
    if (opts.before) q.set('before', String(opts.before));
    if (opts.after) q.set('after', String(opts.after));
    return request<Message[]>('GET', `/api/v1/conversations/${encodeURIComponent(id)}/messages?${q}`);
  },
  send: (id: string, m: { body?: string; type?: string; fileId?: string; clientMsgId: string }) =>
    request<Message>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/messages`, { type: m.type ?? 'text', body: m.body ?? '', fileId: m.fileId, clientMsgId: m.clientMsgId }),
  read: (id: string, seq: number) => request<null>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/read`, { seq }),
  openDirect: (userId: string) => request<Conversation>('POST', '/api/v1/conversations/direct', { userId }),
  typing: (id: string) => request<null>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/typing`),
  createPoll: (id: string, p: { question: string; options: string[]; multiple: boolean; anonymous: boolean }) =>
    request<{ poll: Poll; message: Message }>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/polls`, p),
  poll: (pid: string) => request<Poll>('GET', `/api/v1/polls/${encodeURIComponent(pid)}`),
  vote: (pid: string, optionIds: string[]) => request<Poll>('POST', `/api/v1/polls/${encodeURIComponent(pid)}/vote`, { optionIds }),
  closePoll: (pid: string) => request<Poll>('POST', `/api/v1/polls/${encodeURIComponent(pid)}/close`),
  searchIn: (conversationId: string, q: string) =>
    request<Message[]>('GET', `/api/v1/messages/search?q=${encodeURIComponent(q)}&conversationId=${encodeURIComponent(conversationId)}`),
  notes: (id: string) => request<ChatNote[]>('GET', `/api/v1/conversations/${encodeURIComponent(id)}/notes`),
  addNote: (id: string, body: string, fileIds: string[]) => request<ChatNote>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/notes`, { body, fileIds }),
  editNote: (id: string, nid: string, body: string) => request<ChatNote>('PATCH', `/api/v1/conversations/${encodeURIComponent(id)}/notes/${encodeURIComponent(nid)}`, { body }),
  deleteNote: (id: string, nid: string) => request<null>('DELETE', `/api/v1/conversations/${encodeURIComponent(id)}/notes/${encodeURIComponent(nid)}`),
  addComment: (id: string, nid: string, body: string) =>
    request<ChatNote>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/notes/${encodeURIComponent(nid)}/comments`, { body }),
  deleteComment: (id: string, nid: string, cid: string) =>
    request<null>('DELETE', `/api/v1/conversations/${encodeURIComponent(id)}/notes/${encodeURIComponent(nid)}/comments/${encodeURIComponent(cid)}`),
  albums: (id: string) => request<ChatAlbum[]>('GET', `/api/v1/conversations/${encodeURIComponent(id)}/albums`),
  addAlbum: (id: string, name: string, fileIds: string[]) => request<ChatAlbum[]>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/albums`, { name, fileIds }),
  albumPhotos: (id: string, aid: string) => request<AlbumPhoto[]>('GET', `/api/v1/conversations/${encodeURIComponent(id)}/albums/${encodeURIComponent(aid)}`),
  addAlbumPhotos: (id: string, aid: string, fileIds: string[]) =>
    request<AlbumPhoto[]>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/albums/${encodeURIComponent(aid)}/photos`, { fileIds }),
  removeAlbumPhoto: (id: string, aid: string, fid: string) =>
    request<AlbumPhoto[]>('DELETE', `/api/v1/conversations/${encodeURIComponent(id)}/albums/${encodeURIComponent(aid)}/photos/${encodeURIComponent(fid)}`),
  deleteAlbum: (id: string, aid: string) => request<ChatAlbum[]>('DELETE', `/api/v1/conversations/${encodeURIComponent(id)}/albums/${encodeURIComponent(aid)}`),
  media: (id: string, kind: 'image' | 'file' | 'link') => request<ChatMedia[]>('GET', `/api/v1/conversations/${encodeURIComponent(id)}/media?kind=${kind}`),
  async exportChat(id: string): Promise<Blob> {
    const resp = await authedFetch(`/api/v1/conversations/${encodeURIComponent(id)}/export`);
    if (!resp.ok) await parse(resp);
    return resp.blob();
  },
  createGroup: (orgId: string, name: string, memberIds: string[]) =>
    request<Conversation>('POST', '/api/v1/conversations/group', { orgId, name, memberIds }),
  sendFull: (id: string, m: { body: string; clientMsgId: string; replyTo?: string; ding?: boolean; mentions?: string[] }) =>
    request<Message>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/messages`, { type: 'text', ...m }),
  edit: (messageId: string, body: string) => request<Message>('PATCH', `/api/v1/messages/${encodeURIComponent(messageId)}`, { body }),
  recall: (messageId: string) => request<null>('POST', `/api/v1/messages/${encodeURIComponent(messageId)}/recall`),
  react: (messageId: string, emoji: string | null) =>
    request<Message | null>(emoji ? 'PUT' : 'DELETE', `/api/v1/messages/${encodeURIComponent(messageId)}/reaction`, emoji ? { emoji } : undefined),
  forward: (messageId: string, to: string[]) => request<Message[]>('POST', `/api/v1/messages/${encodeURIComponent(messageId)}/forward`, { to }),
  reads: (messageId: string) => request<{ userId: string; displayName: string; read: boolean }[]>('GET', `/api/v1/messages/${encodeURIComponent(messageId)}/reads`),
  dingState: (messageId: string) => request<{ userId: string; displayName: string; ackedAt: number | null }[]>('GET', `/api/v1/messages/${encodeURIComponent(messageId)}/ding`),
  ackDing: (messageId: string) => request<null>('POST', `/api/v1/messages/${encodeURIComponent(messageId)}/ding-ack`),
  pendingDings: (id: string) => request<Message[]>('GET', `/api/v1/conversations/${encodeURIComponent(id)}/pending-dings`),
  pins: (id: string) => request<Message[]>('GET', `/api/v1/conversations/${encodeURIComponent(id)}/pins`),
  pin: (id: string, messageId: string, on: boolean) =>
    request<null>(on ? 'PUT' : 'DELETE', `/api/v1/conversations/${encodeURIComponent(id)}/pins/${encodeURIComponent(messageId)}`),
  search: (q: string) => request<Message[]>('GET', `/api/v1/messages/search?q=${encodeURIComponent(q)}`),
  rename: (id: string, name: string) => request<Conversation>('PATCH', `/api/v1/conversations/${encodeURIComponent(id)}`, { name }),
  addMembers: (id: string, userIds: string[]) => request<Conversation>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/members`, { userIds }),
  removeMember: (id: string, uid: string) => request<null>('DELETE', `/api/v1/conversations/${encodeURIComponent(id)}/members/${encodeURIComponent(uid)}`),
  mute: (id: string, muted: boolean) => request<null>('POST', `/api/v1/conversations/${encodeURIComponent(id)}/mute`, { muted }),
  async upload(conversationId: string, file: File): Promise<FileInfo> {
    const form = new FormData();
    form.append('file', file, file.name);
    return (await parse(await authedFetch(`/api/v1/files?conversationId=${encodeURIComponent(conversationId)}`, { method: 'POST', body: form }))) as FileInfo;
  },
  setThumb: (fileId: string, thumbId: string) => request<null>('PUT', `/api/v1/files/${encodeURIComponent(fileId)}/thumb`, { thumbId }),
  async fileBlob(id: string): Promise<Blob> {
    const resp = await authedFetch(`/api/v1/files/${encodeURIComponent(id)}`);
    if (!resp.ok) await parse(resp);
    return resp.blob();
  },
};

export interface OrgSticker {
  id: string;
  pack: string;
  label: string;
}

export interface GifResult {
  id: string;
  title: string;
  width: number;
  height: number;
}

const blobCache = new Map<string, Promise<string>>();
/** A signed-in image (org sticker, GIF preview) as an object URL, fetched once per page. */
export function blobUrl(path: string): Promise<string> {
  let p = blobCache.get(path);
  if (!p) {
    p = authedFetch(path).then(async (r) => {
      if (!r.ok) throw new Error('image ' + r.status);
      return URL.createObjectURL(await r.blob());
    });
    p.catch(() => blobCache.delete(path));
    blobCache.set(path, p);
  }
  return p;
}

export const fun = {
  orgStickers: (orgId: string) => request<OrgSticker[]>('GET', `/api/v1/orgs/${encodeURIComponent(orgId)}/stickers`),
  async addOrgSticker(orgId: string, pack: string, label: string, file: File): Promise<OrgSticker> {
    const form = new FormData();
    form.append('pack', pack);
    form.append('label', label);
    form.append('file', file, file.name);
    return (await parse(await authedFetch(`/api/v1/orgs/${encodeURIComponent(orgId)}/stickers`, { method: 'POST', body: form }))) as OrgSticker;
  },
  removeOrgSticker: (orgId: string, id: string) => request<null>('DELETE', `/api/v1/orgs/${encodeURIComponent(orgId)}/stickers/${encodeURIComponent(id)}`),
  searchGifs: (q: string, offset = 0) => request<{ gifs: GifResult[]; next: number | null }>('GET', `/api/v1/gifs?q=${encodeURIComponent(q)}&offset=${offset}`),
  sendGif: (conversationId: string, gifId: string, clientMsgId: string) =>
    request<Message>('POST', `/api/v1/conversations/${encodeURIComponent(conversationId)}/gif`, { gifId, clientMsgId }),
};

export interface AppNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  data: Record<string, string> | null;
  createdAt: number;
  read: boolean;
}

export const notifications = {
  list: (type?: string) => request<{ items: AppNotification[]; unread: number }>('GET', '/api/v1/notifications?limit=30' + (type ? '&type=' + encodeURIComponent(type) : '')),
  read: (id: string) => request<null>('POST', `/api/v1/notifications/${encodeURIComponent(id)}/read`),
  readAll: () => request<null>('POST', '/api/v1/notifications/read-all'),
};

// ---------- calls ----------

export interface CallMember {
  userId: string;
  displayName: string;
  state: 'ringing' | 'joined' | 'declined' | 'missed' | 'left' | string;
}

export interface Call {
  id: string;
  conversationId: string;
  conversationName: string; // group name; empty for a direct chat
  isGroup: boolean;
  orgId: string;
  kind: 'audio' | 'video';
  status: 'ringing' | 'active' | 'ended';
  outcome: string;
  callerId: string;
  callerName: string;
  createdAt: number;
  answeredAt: number | null;
  endedAt: number | null;
  members: CallMember[];
}

export const calls = {
  start: (conversationId: string, kind: 'audio' | 'video') =>
    request<{ call: Call; grant: JoinGrant }>('POST', `/api/v1/conversations/${encodeURIComponent(conversationId)}/calls`, { kind }),
  active: () => request<Call[]>('GET', '/api/v1/calls/active'),
  get: (id: string) => request<Call>('GET', `/api/v1/calls/${encodeURIComponent(id)}`),
  accept: (id: string) => request<{ call: Call; grant: JoinGrant }>('POST', `/api/v1/calls/${encodeURIComponent(id)}/accept`),
  decline: (id: string) => request<null>('POST', `/api/v1/calls/${encodeURIComponent(id)}/decline`),
  leave: (id: string) => request<null>('POST', `/api/v1/calls/${encodeURIComponent(id)}/leave`),
  /** Hang up while the page is closing: the request outlives the page. */
  leaveOnUnload: (id: string) => {
    if (!accessToken) return;
    void fetch(`/api/v1/calls/${encodeURIComponent(id)}/leave`, { method: 'POST', keepalive: true, headers: { Authorization: 'Bearer ' + accessToken }, credentials: 'same-origin' }).catch(() => undefined);
  },
};

// ---------- approvals (OA) ----------

export interface FormField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'money' | 'date' | 'select';
  required: boolean;
  options?: string[];
}

export interface StepDef {
  name: string;
  mode: 'any' | 'all';
  approverIds: string[];
}

export interface ApprovalTemplate {
  id: string;
  orgId: string;
  name: string;
  description: string;
  icon: string;
  fields: FormField[];
  steps: StepDef[]; // empty: requester chooses approvers
  cc: string[];
  archived: boolean;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'returned' | 'withdrawn';

export interface Approval {
  id: string;
  orgId: string;
  templateId: string | null;
  templateName: string;
  requesterId: string;
  requesterName: string;
  title: string;
  summary: string;
  fields?: FormField[];
  form?: Record<string, string>;
  status: ApprovalStatus;
  currentStep: number;
  steps?: { index: number; name: string; mode: 'any' | 'all'; approvers: { userId: string; displayName: string; decision: string; comment: string; decidedAt: number | null }[] }[];
  cc?: { userId: string; displayName: string }[];
  events?: { actorId: string | null; actorName: string; action: string; detail: string; createdAt: number }[];
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  myTurn: boolean;
}

export const approvals = {
  templates: (orgId: string, all = false) => request<ApprovalTemplate[]>('GET', `/api/v1/orgs/${encodeURIComponent(orgId)}/approval-templates${all ? '?all=1' : ''}`),
  createTemplate: (orgId: string, t: Partial<ApprovalTemplate>) => request<ApprovalTemplate>('POST', `/api/v1/orgs/${encodeURIComponent(orgId)}/approval-templates`, t),
  updateTemplate: (id: string, t: Partial<ApprovalTemplate>) => request<ApprovalTemplate>('PUT', `/api/v1/approval-templates/${encodeURIComponent(id)}`, t),
  list: (orgId: string, box: string) => request<Approval[]>('GET', `/api/v1/approvals?orgId=${encodeURIComponent(orgId)}&box=${box}`),
  get: (id: string) => request<Approval>('GET', `/api/v1/approvals/${encodeURIComponent(id)}`),
  create: (b: { templateId: string; form: Record<string, string>; steps?: StepDef[]; cc?: string[] }) => request<Approval>('POST', '/api/v1/approvals', b),
  decide: (id: string, decision: 'approve' | 'reject' | 'return', comment: string) =>
    request<Approval>('POST', `/api/v1/approvals/${encodeURIComponent(id)}/decision`, { decision, comment }),
  withdraw: (id: string) => request<Approval>('POST', `/api/v1/approvals/${encodeURIComponent(id)}/withdraw`),
  resubmit: (id: string, form: Record<string, string>) => request<Approval>('POST', `/api/v1/approvals/${encodeURIComponent(id)}/resubmit`, { form }),
  comment: (id: string, body: string) => request<Approval>('POST', `/api/v1/approvals/${encodeURIComponent(id)}/comments`, { body }),
};

// ---------- attendance (OA) ----------

export interface AttendanceSettings {
  workStart: string;
  workEnd: string;
  graceMinutes: number;
  workdays: number[]; // 1=Mon … 7=Sun
  allowedNetworks: string[];
  officeLat: number | null;
  officeLng: number | null;
  officeRadiusM: number;
  /** none, circle (office point + radius) or polygon (a boundary drawn by HRD). */
  areaMode: 'none' | 'circle' | 'polygon';
  areaPolygon: [number, number][]; // [lat, lng]
  areaMarginM: number;
  /** A live camera picture with every clock-in/out. */
  photoRequired: boolean;
  /** A face scan (random steps + match with the registered face) instead. */
  faceRequired: boolean;
  /** Match % (70–85) that passes. */
  faceThreshold: number;
  /** Days off for everyone: not absent, not late. */
  holidays?: { date: string; name: string }[];
  /** Only these explicitly selected members may clock outside the area/network. */
  outsideUserIds?: string[];
  /** 'all' = everyone in org, 'selected' = only users listed in clockUserIds may clock via app. */
  clockAccessMode?: 'all' | 'selected';
  clockUserIds?: string[];
  /** Once clocked in, clocking out stays closed until workEnd (workdays only). */
  earlyOutLock?: boolean;
}

export interface FaceMe {
  status: 'none' | 'pending' | 'active';
  activeSince: number | null;
  pendingSince: number | null;
  ready: boolean;
  faceRequired: boolean;
  faceThreshold: number;
}

export interface FaceEnrollment {
  id: string;
  userId: string;
  displayName: string;
  department: string;
  status: 'pending' | 'active';
  createdAt: number;
  decidedAt: number | null;
}

export interface FaceChallenge {
  id: string;
  steps: ('turn_left' | 'turn_right' | 'blink' | 'smile')[];
  expiresAt: number;
  attempts: number;
  maxAttempts: number;
  ready: boolean;
}

export type FaceOutcome = { status: 'pass' | 'review'; score: number | null; note: string };

/** One clock-in/out in HRD's daily log. */
export interface AttendanceLogEntry {
  id: string;
  userId: string;
  displayName: string;
  department: string;
  kind: 'in' | 'out';
  at: number;
  source: string;
  lat: number | null;
  lng: number | null;
  note: string;
  photo: 'ok' | 'expired' | 'none';
  photoSkipReason: string;
  corrected: boolean;
  faceStatus: '' | 'pass' | 'review' | 'approved' | 'rejected';
  faceScore: number | null;
  faceNote: string;
  /** Sending to BACKoffice. */
  backoffice: '' | 'hold' | 'pending' | 'sent' | 'failed' | 'no_id' | 'skip';
  backofficeError: string;
  outsideType: string;
  outsideLabel: string;
  outsideReason: string;
  outsideDistance: number | null;
}

export interface BackofficeInfo {
  configured: boolean;
  host: string;
  deviceSn: string;
  counts: Partial<Record<'hold' | 'pending' | 'sent' | 'failed' | 'no_id' | 'skip', number>>;
  lastError: string;
  lastSentAt?: number;
  membersWithoutId: number;
}

/** Why someone clocks out outside the area (picked, then their own words). */
export interface OutsideReason {
  outsideType: string;
  outsideReason: string;
}
export const OUTSIDE_TYPES: [string, string][] = [
  ['official', 'ไปราชการ / ประชุมนอกสถานที่'],
  ['community', 'ปฏิบัติงานในชุมชน / เยี่ยมบ้าน'],
  ['refer', 'ส่งต่อผู้ป่วย'],
  ['training', 'อบรม / สัมมนา'],
  ['other', 'อื่น ๆ'],
];

/** Proof sent with a clock request: the camera picture's id. */
export type ClockPhoto = { photoId: string };

export interface DayStatus {
  date: string;
  in: number | null;
  out: number | null;
  status: 'on_time' | 'late' | 'absent' | 'leave' | 'off' | 'holiday' | 'upcoming' | 'working' | 'incomplete' | 'not_member';
  lateMinutes: number;
  corrected: boolean;
  leave?: string;
  /** The holiday's name when status is holiday. */
  holiday?: string;
  /** The first face scan that day that did not pass, for the clock-in or out still missing. */
  scanFailedKind?: 'in' | 'out';
  scanFailedAt?: number;
}

/** A face scan that clocked nothing (refused, given up or timed out), in HRD's daily log. */
export interface ScanFailure {
  userId: string;
  displayName: string;
  department: string;
  kind: 'in' | 'out';
  at: number;
  reason: string;
  score: number | null;
}

export interface AttendanceSummary {
  userId: string;
  displayName: string;
  department: string;
  present: number;
  late: number;
  lateMinutes: number;
  absent: number;
  leave: number;
  incomplete: number;
}

const att = (orgId: string) => `/api/v1/orgs/${encodeURIComponent(orgId)}/attendance`;

export const attendance = {
  today: (orgId: string) => request<{ today: DayStatus; settings: AttendanceSettings; serverTime: number }>('GET', att(orgId) + '/today'),
  clock: (orgId: string, kind: 'in' | 'out', pos?: { lat: number; lng: number; accuracy: number }, photo?: ClockPhoto, outside?: OutsideReason) =>
    request<{ today: DayStatus; settings: AttendanceSettings }>('POST', att(orgId) + '/clock', { kind, ...pos, ...photo, ...outside }),
  /** Uploads a camera picture (small JPEG) for the clock request that follows. */
  async uploadPhoto(orgId: string, jpeg: Blob): Promise<string> {
    const resp = await authedFetch(att(orgId) + '/photo', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg });
    return ((await parse(resp)) as { photoId: string }).photoId;
  },
  log: (orgId: string, date: string) => request<{ date: string; records: AttendanceLogEntry[]; failures?: ScanFailure[] }>('GET', att(orgId) + '/log?date=' + date),
  /** A record's picture as an object URL (HRD and the person only). */
  photoUrl: (orgId: string, recordId: string) => blobUrl(att(orgId) + '/records/' + encodeURIComponent(recordId) + '/photo'),
  review: (orgId: string, recordId: string, approve: boolean) => request<{ faceStatus: string }>('POST', att(orgId) + '/records/' + encodeURIComponent(recordId) + '/review', { approve }),

  backoffice: (orgId: string) => request<BackofficeInfo>('GET', att(orgId) + '/backoffice'),
  /** Reads (never writes) a device's records for today in BACKoffice. */
  testBackoffice: (orgId: string, deviceSn: string) =>
    request<{ ok: boolean; message: string; deviceSn?: string; date?: string; count?: number }>('POST', att(orgId) + '/backoffice/test', { deviceSn }),
  retryBackoffice: (orgId: string) => request<BackofficeInfo>('POST', att(orgId) + '/backoffice/retry'),

  faceMe: (orgId: string) => request<FaceMe>('GET', att(orgId) + '/face/me'),
  async enrollFace(orgId: string, pictures: { front: Blob; left: Blob; right: Blob }): Promise<FaceMe> {
    const form = new FormData();
    form.append('consent', 'yes');
    for (const [k, v] of Object.entries(pictures)) form.append(k, v, k + '.jpg');
    return (await parse(await authedFetch(att(orgId) + '/face/enroll', { method: 'POST', body: form }))) as FaceMe;
  },
  withdrawFace: (orgId: string) => request<FaceMe>('DELETE', att(orgId) + '/face/me'),
  faceEnrollments: (orgId: string) => request<FaceEnrollment[]>('GET', att(orgId) + '/face/enrollments'),
  decideFace: (orgId: string, id: string, approve: boolean) =>
    request<FaceEnrollment[]>('POST', att(orgId) + '/face/enrollments/' + encodeURIComponent(id) + '/decision', { approve }),
  /** Registration picture (HRD and the person). Not cached: it changes on re-registration. */
  async enrollmentPhoto(orgId: string, id: string): Promise<string> {
    const r = await authedFetch(att(orgId) + '/face/enrollments/' + encodeURIComponent(id) + '/photo');
    if (!r.ok) throw new Error('photo ' + r.status);
    return URL.createObjectURL(await r.blob());
  },
  /** Someone's approved face (HRD), to compare with a clock-in picture. */
  async registeredFace(orgId: string, userId: string): Promise<string> {
    const r = await authedFetch(att(orgId) + '/face/users/' + encodeURIComponent(userId) + '/photo');
    if (!r.ok) throw new Error('photo ' + r.status);
    return URL.createObjectURL(await r.blob());
  },
  resetUserFace: (orgId: string, userId: string) =>
    request<FaceEnrollment[]>('DELETE', att(orgId) + '/face/users/' + encodeURIComponent(userId)),
  userDetail: (orgId: string, userId: string, month: string) =>
    request<{ days: DayStatus[]; records: AttendanceLogEntry[]; face: FaceMe }>('GET', `${att(orgId)}/users/${encodeURIComponent(userId)}?month=${encodeURIComponent(month)}`),
  setUserRecord: (orgId: string, userId: string, body: { date: string; kind: 'in' | 'out'; time: string; note?: string }) =>
    request<{ ok: boolean }>('POST', `${att(orgId)}/users/${encodeURIComponent(userId)}/records`, body),
  faceChallenge: (orgId: string, kind: 'in' | 'out') => request<FaceChallenge>('POST', att(orgId) + '/face/challenge', { kind }),
  /** The person closed the scan, or it timed out, before the pictures were taken (counts as a failed scan). */
  faceAbandon: (orgId: string, challengeId: string, reason: string) =>
    request<{ attempts: number; maxAttempts: number }>('POST', att(orgId) + '/face/challenge/' + encodeURIComponent(challengeId) + '/abandon', { reason }),
  async faceClock(
    orgId: string,
    challengeId: string,
    pictures: Blob[],
    pos?: { lat: number; lng: number; accuracy: number },
    review = false,
    outside?: OutsideReason,
  ): Promise<{ today: DayStatus; settings: AttendanceSettings; face: FaceOutcome }> {
    const form = new FormData();
    form.append('challengeId', challengeId);
    if (outside) {
      form.append('outsideType', outside.outsideType);
      form.append('outsideReason', outside.outsideReason);
    }
    if (pos) {
      form.append('lat', String(pos.lat));
      form.append('lng', String(pos.lng));
      form.append('accuracy', String(pos.accuracy));
    }
    if (review) form.append('review', '1');
    form.append('front', pictures[0], 'front.jpg');
    pictures.slice(1).forEach((p, i) => form.append('step' + i, p, `step${i}.jpg`));
    return (await parse(await authedFetch(att(orgId) + '/face/clock', { method: 'POST', body: form }))) as {
      today: DayStatus;
      settings: AttendanceSettings;
      face: FaceOutcome;
    };
  },
  month: (orgId: string, month: string) => request<DayStatus[]>('GET', att(orgId) + '/me?month=' + month),
  settings: (orgId: string) => request<AttendanceSettings>('GET', att(orgId) + '/settings'),
  saveSettings: (orgId: string, s: AttendanceSettings) => request<AttendanceSettings>('PUT', att(orgId) + '/settings', s),
  report: (orgId: string, month: string) => request<{ month: string; people: AttendanceSummary[] }>('GET', att(orgId) + '/report?month=' + month),
  async reportCsv(orgId: string, month: string): Promise<Blob> {
    const resp = await authedFetch(att(orgId) + '/report?format=csv&month=' + month);
    if (!resp.ok) await parse(resp);
    return resp.blob();
  },
  correct: (orgId: string, c: { date: string; kind: 'in' | 'out'; time: string; reason: string }) => request<Approval>('POST', att(orgId) + '/corrections', c),
};

// ---------- tasks (OA) ----------

export type TaskStatus = 'todo' | 'doing' | 'done' | 'cancelled';
export type TaskPriority = 'normal' | 'high' | 'urgent';

export interface Task {
  id: string;
  orgId: string;
  title: string;
  description: string;
  creatorId: string;
  creatorName: string;
  assigneeId: string;
  assigneeName: string;
  dueAt: number | null;
  priority: TaskPriority;
  status: TaskStatus;
  sourceConversationId: string | null;
  sourceMessageId: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  overdue: boolean;
  comments?: { id: string; userId: string; userName: string; body: string; createdAt: number }[];
}

// ---------- announcements (ประกาศ) ----------
export interface Announcement {
  id: string;
  orgId: string;
  title: string;
  body: string;
  authorId: string;
  authorName: string;
  requireAck: boolean;
  pinned: boolean;
  /** Department names; empty = the whole organization. */
  audience: string[];
  createdAt: number;
  recipient: boolean;
  readAt: number | null;
  ackedAt: number | null;
  stats?: { recipients: number; read: number; acked: number };
  /** Attached files, in order. */
  files?: FileInfo[];
  /** Attached web links (name optional). */
  links?: AnnouncementLink[];
}

export interface AnnouncementLink {
  url: string;
  title?: string;
}

export interface AnnouncementReceipt {
  userId: string;
  name: string;
  departmentName: string | null;
  readAt: number | null;
  ackedAt: number | null;
}

/** Still waiting for this person: unread, or unacknowledged when asked. */
export function announcementPending(a: Announcement): boolean {
  return a.recipient && (a.requireAck ? !a.ackedAt : !a.readAt);
}

export const announcements = {
  list: (orgId: string) => request<Announcement[]>('GET', `/api/v1/orgs/${encodeURIComponent(orgId)}/announcements`),
  create: (orgId: string, a: { title: string; body: string; requireAck: boolean; pinned: boolean; departmentIds: string[]; fileIds?: string[]; links?: AnnouncementLink[] }) =>
    request<Announcement>('POST', `/api/v1/orgs/${encodeURIComponent(orgId)}/announcements`, a),
  read: (id: string) => request<void>('POST', `/api/v1/announcements/${encodeURIComponent(id)}/read`),
  ack: (id: string) => request<void>('POST', `/api/v1/announcements/${encodeURIComponent(id)}/ack`),
  receipts: (id: string) => request<AnnouncementReceipt[]>('GET', `/api/v1/announcements/${encodeURIComponent(id)}/receipts`),
  nudge: (id: string) => request<{ nudged: number }>('POST', `/api/v1/announcements/${encodeURIComponent(id)}/nudge`),
  setPinned: (id: string, pinned: boolean) => request<void>('PATCH', `/api/v1/announcements/${encodeURIComponent(id)}`, { pinned }),
  remove: (id: string) => request<void>('DELETE', `/api/v1/announcements/${encodeURIComponent(id)}`),
};

export const tasks = {
  list: (orgId: string, view: string, status: string) => request<Task[]>('GET', `/api/v1/tasks?orgId=${encodeURIComponent(orgId)}&view=${view}&status=${status}`),
  get: (id: string) => request<Task>('GET', `/api/v1/tasks/${encodeURIComponent(id)}`),
  create: (t: { orgId: string; title: string; description?: string; assigneeId?: string; dueAt?: number | null; priority?: TaskPriority; messageId?: string }) =>
    request<Task>('POST', '/api/v1/tasks', t),
  update: (id: string, patch: Partial<Pick<Task, 'title' | 'description' | 'assigneeId' | 'priority' | 'status'>> & { dueAt?: number; clearDue?: boolean }) =>
    request<Task>('PATCH', `/api/v1/tasks/${encodeURIComponent(id)}`, patch),
  comment: (id: string, body: string) => request<Task>('POST', `/api/v1/tasks/${encodeURIComponent(id)}/comments`, { body }),
};

// ---------- drive ----------

export type DriveRole = '' | 'viewer' | 'editor' | 'manager';

export interface DriveFolder {
  id: string;
  name: string;
  parentId: string | null;
  restricted: boolean;
  createdBy: string;
  updatedAt: number;
  role: DriveRole;
}

export interface DriveFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  folderId: string | null;
  uploaderId: string;
  uploaderName: string;
  createdAt: number;
  updatedAt: number;
  versionNo: number;
  role: DriveRole;
  canDelete: boolean;
}

export interface DriveListing {
  role: DriveRole;
  folder?: { id: string; name: string; restricted: boolean; parentId: string | null };
  path: { id: string; name: string }[];
  folders: DriveFolder[];
  files: DriveFile[];
}

export interface AclEntry {
  principalType: 'org' | 'department' | 'user';
  principalId: string;
  role: 'viewer' | 'editor' | 'manager';
  name?: string;
}

const dr = (orgId: string) => `/api/v1/orgs/${encodeURIComponent(orgId)}/drive`;

export const drive = {
  /** Posts a Drive file into chats as a copy everyone there can open. */
  sendToChats: (fileId: string, to: string[]) => request<Message[]>('POST', `/api/v1/files/${encodeURIComponent(fileId)}/send`, { to }),
  list: (orgId: string, folder = '', q = '') => request<DriveListing>('GET', `${dr(orgId)}?folder=${encodeURIComponent(folder)}&q=${encodeURIComponent(q)}`),
  createFolder: (orgId: string, name: string, parentId: string) => request<{ id: string }>('POST', dr(orgId) + '/folders', { name, parentId }),
  updateFolder: (orgId: string, id: string, patch: { name?: string; parentId?: string }) => request<null>('PATCH', `${dr(orgId)}/folders/${encodeURIComponent(id)}`, patch),
  deleteFolder: (orgId: string, id: string) => request<null>('DELETE', `${dr(orgId)}/folders/${encodeURIComponent(id)}`),
  acl: (orgId: string, id: string) => request<{ restricted: boolean; entries: AclEntry[] }>('GET', `${dr(orgId)}/folders/${encodeURIComponent(id)}/acl`),
  setAcl: (orgId: string, id: string, restricted: boolean, entries: AclEntry[]) =>
    request<{ restricted: boolean; entries: AclEntry[] }>('PUT', `${dr(orgId)}/folders/${encodeURIComponent(id)}/acl`, { restricted, entries }),
  trash: (orgId: string) => request<{ type: 'file' | 'folder'; id: string; name: string; deletedAt: number; deletedBy: string }[]>('GET', dr(orgId) + '/trash'),
  restore: (orgId: string, type: string, id: string) => request<null>('POST', `${dr(orgId)}/trash/${type}/${encodeURIComponent(id)}`),
  purge: (orgId: string, type: string, id: string) => request<null>('DELETE', `${dr(orgId)}/trash/${type}/${encodeURIComponent(id)}`),
  updateFile: (id: string, patch: { name?: string; folderId?: string }) => request<null>('PATCH', `/api/v1/files/${encodeURIComponent(id)}`, patch),
  deleteFile: (id: string) => request<null>('DELETE', `/api/v1/files/${encodeURIComponent(id)}`),
  versions: (id: string) => request<{ id: string; versionNo: number; name: string; size: number; uploadedBy: string; createdAt: number }[]>('GET', `/api/v1/files/${encodeURIComponent(id)}/versions`),
  restoreVersion: (id: string, vid: string) => request<null>('POST', `/api/v1/files/${encodeURIComponent(id)}/versions/${encodeURIComponent(vid)}/restore`),
  links: (id: string) => request<{ id: string; createdBy: string; createdAt: number; expiresAt: number; active: boolean; downloads: number }[]>('GET', `/api/v1/files/${encodeURIComponent(id)}/links`),
  createLink: (id: string, expiresInDays: number) => request<{ id: string; path: string; url?: string; expiresAt: number }>('POST', `/api/v1/files/${encodeURIComponent(id)}/links`, { expiresInDays }),
  revokeLink: (id: string, lid: string) => request<null>('DELETE', `/api/v1/files/${encodeURIComponent(id)}/links/${encodeURIComponent(lid)}`),
  departments: (orgId: string) => request<{ id: string; name: string; parentId?: string | null }[]>('GET', `/api/v1/orgs/${encodeURIComponent(orgId)}/departments`),
  async upload(query: string, file: File): Promise<FileInfo> {
    const form = new FormData();
    form.append('file', file, file.name);
    return (await parse(await authedFetch(`/api/v1/files?${query}`, { method: 'POST', body: form }))) as FileInfo;
  },
  /** I have the file open online: who else has, and the current version number. */
  editing: (id: string) =>
    request<{ editors: { userId: string; name: string; since: number }[]; versionNo: number }>('POST', `/api/v1/files/${encodeURIComponent(id)}/editing`, {}),
  leaveEditing: (id: string) => request<null>('DELETE', `/api/v1/files/${encodeURIComponent(id)}/editing`),
  /** A Drive file's bytes and stored name (for editing it online). */
  async open(id: string): Promise<{ bytes: ArrayBuffer; name: string }> {
    const resp = await authedFetch(`/api/v1/files/${encodeURIComponent(id)}`);
    if (!resp.ok) await parse(resp);
    return { bytes: await resp.arrayBuffer(), name: filenameFromDisposition(resp.headers.get('Content-Disposition')) };
  },
};

export const api = {
  serverInfo: () => request<ServerInfo>('GET', '/api/v1/server-info'),
  orgs: () => request<Org[]>('GET', '/api/v1/orgs'),
  createOrg: (name: string) => request<Org>('POST', '/api/v1/orgs', { name }),
  joinOrg: (inviteCode: string) => request<Org>('POST', '/api/v1/orgs/join', { inviteCode }),
  org: (id: string) => request<Org>('GET', `/api/v1/orgs/${encodeURIComponent(id)}`),
  rotateInvite: (id: string) => request<Org>('POST', `/api/v1/orgs/${encodeURIComponent(id)}/invite-code`),
  members: (orgId: string) => request<Member[]>('GET', `/api/v1/orgs/${encodeURIComponent(orgId)}/members`),
  adminUsers: (q: string, status = '') =>
    request<AdminUser[]>('GET', '/api/v1/admin/users?' + new URLSearchParams({ q, status }).toString()),
  adminSummary: () => request<AdminSummary>('GET', '/api/v1/admin/summary'),
  adminResetPassword: (id: string) => request<{ temporaryPassword: string }>('POST', `/api/v1/admin/users/${encodeURIComponent(id)}/reset-password`),
  adminSetDisabled: (id: string, disabled: boolean) => request<void>('POST', `/api/v1/admin/users/${encodeURIComponent(id)}/${disabled ? 'disable' : 'enable'}`),
  adminAudit: (f: { user?: string; action?: string; before?: number }) =>
    request<AuditEntry[]>(
      'GET',
      '/api/v1/admin/audit?' + new URLSearchParams(Object.entries({ ...f, limit: 100 }).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString(),
    ),
  updateMember: (orgId: string, userId: string, patch: { role?: string; title?: string; departmentId?: string; displayName?: string; backofficeId?: string }) =>
    request<Member>('PATCH', `/api/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`, patch),
  removeOrgMember: (orgId: string, userId: string) => request<null>('DELETE', `/api/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`),
  departments: (orgId: string) =>
    request<{ id: string; name: string; parentId: string | null; memberCount: number }[]>('GET', `/api/v1/orgs/${encodeURIComponent(orgId)}/departments`),
  autoGroups: (orgId: string) => request<AutoGroup[]>('GET', `/api/v1/orgs/${encodeURIComponent(orgId)}/auto-groups`),
  createAutoGroups: (orgId: string, body: { scope: 'org' | 'dept' | 'all_departments'; name?: string; departmentId?: string }) =>
    request<AutoGroup[]>('POST', `/api/v1/orgs/${encodeURIComponent(orgId)}/auto-groups`, body),
  joinAutoGroup: (orgId: string, id: string) => request<AutoGroup[]>('POST', `/api/v1/orgs/${encodeURIComponent(orgId)}/auto-groups/${encodeURIComponent(id)}/join`),
  createDepartment: (orgId: string, name: string, parentId?: string) =>
    request<{ id: string }>('POST', `/api/v1/orgs/${encodeURIComponent(orgId)}/departments`, { name, parentId: parentId || undefined }),
  renameDepartment: (orgId: string, id: string, name: string) =>
    request<null>('PATCH', `/api/v1/orgs/${encodeURIComponent(orgId)}/departments/${encodeURIComponent(id)}`, { name }),
  deleteDepartment: (orgId: string, id: string) => request<null>('DELETE', `/api/v1/orgs/${encodeURIComponent(orgId)}/departments/${encodeURIComponent(id)}`),
  resetStaffPassword: (orgId: string, userId: string) =>
    request<void>('POST', `/api/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}/reset-password`),
  meetings: (from: number, to: number) => request<Meeting[]>('GET', `/api/v1/meetings?from=${from}&to=${to}`),
  meeting: (id: string) => request<Meeting>('GET', `/api/v1/meetings/${encodeURIComponent(id)}`),
  createMeeting: (m: MeetingInput) => request<Meeting>('POST', '/api/v1/meetings', m),
  updateMeeting: (id: string, m: MeetingInput) => request<Meeting>('PATCH', `/api/v1/meetings/${encodeURIComponent(id)}`, m),
  respond: (id: string, response: string) => request<Meeting>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/respond`, { response }),
  cancel: (id: string) => request<Meeting>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/cancel`),
  /** A grant, or {status:'waiting'} while the host has not admitted us yet. */
  join: (id: string) => request<JoinGrant | { status: 'waiting' }>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/join`),
  lobby: (id: string) => request<LobbyEntry[]>('GET', `/api/v1/meetings/${encodeURIComponent(id)}/lobby`),
  guestLink: (id: string) => request<GuestLink>('GET', `/api/v1/meetings/${encodeURIComponent(id)}/guest-link`),
  openGuestLink: (id: string) => request<GuestLink>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/guest-link`),
  closeGuestLink: (id: string) => request<null>('DELETE', `/api/v1/meetings/${encodeURIComponent(id)}/guest-link`),
  setGuestAutoAdmit: (id: string, autoAdmit: boolean) => request<GuestLink>('PATCH', `/api/v1/meetings/${encodeURIComponent(id)}/guest-link`, { autoAdmit }),
  decide: (id: string, uid: string, decision: 'admit' | 'deny') =>
    request<null>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/lobby/${encodeURIComponent(uid)}`, { decision }),
  roomSettings: (id: string, s: RoomSettings) => request<Meeting>('PATCH', `/api/v1/meetings/${encodeURIComponent(id)}/room`, s),
  setRole: (id: string, uid: string, role: 'cohost' | 'member') =>
    request<Meeting>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/participants/${encodeURIComponent(uid)}/role`, { role }),
  transfer: (id: string, uid: string) => request<Meeting>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/organizer`, { userId: uid }),
  hostMute: (id: string, uid: string) =>
    request<{ muted: boolean }>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/participants/${encodeURIComponent(uid)}/mute`),
  hostRemove: (id: string, uid: string) =>
    request<null>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/participants/${encodeURIComponent(uid)}/remove`),
  endMeeting: (id: string) => request<Meeting>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/end`),
  attendance: (id: string) => request<Attendance[]>('GET', `/api/v1/meetings/${encodeURIComponent(id)}/attendance`),
  transcript: (id: string) => request<MeetingTranscript>('GET', `/api/v1/meetings/${encodeURIComponent(id)}/transcript`),
  say: (id: string, text: string, at: number) => request<null>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/transcript`, { text, at }),
  deleteTranscript: (id: string) => request<{ deleted: number }>('DELETE', `/api/v1/meetings/${encodeURIComponent(id)}/transcript`),
  saveSummary: (id: string, text: string) => request<{ summary: MeetingSummary | null }>('PUT', `/api/v1/meetings/${encodeURIComponent(id)}/summary`, { text }),
  /** Open the meeting site (or this one) already signed in. */
  handoff: (next: string, site?: 'meeting') => request<{ url?: string; path: string }>('POST', '/api/v1/web-handoff', { next, site }),
};

/** AI apps connected to the meeting site (/mcp), and the consent step. */
export const aiConnect = {
  list: () => request<{ connections: AIConnection[]; mcpUrl: string }>('GET', '/api/v1/mcp/connections'),
  revoke: (id: string) => request<null>('DELETE', `/api/v1/mcp/connections/${encodeURIComponent(id)}`),
  request: (rid: string) => request<{ clientName: string; redirectHost: string }>('GET', `/api/v1/oauth/requests/${encodeURIComponent(rid)}`),
  decide: (rid: string, approve: boolean) => request<{ redirect: string }>('POST', `/api/v1/oauth/requests/${encodeURIComponent(rid)}`, { approve }),
};

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof TypeError) return 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบเครือข่ายแล้วลองใหม่';
  return e instanceof Error ? e.message : String(e);
}

// ---------- online training (the hospital's evidence system, through this server) ----------

export interface TrainingCourse {
  name: string;
  link?: string;
  needsLogin?: boolean;
  lamdub?: number;
}
export interface TrainingMe {
  user: { name: string; role: string; group: string };
  requirements: { options: TrainingCourse[] }[];
  courses: TrainingCourse[];
  uploadedCourses: string[];
  academyUrl: string;
  /** May see every department (organization admins). */
  overview: boolean;
}
export interface TrainingSummaryRow {
  name: string;
  role?: string;
  group?: string;
  percent: number;
  doneCount: number;
  total: number;
  pendingList: TrainingCourse[];
  doneList: { course: string; url: string }[];
}
export interface TrainingDept {
  name: string;
  members: { name: string; role?: string; totalCourses: number; completedCourses: { name: string; url: string }[] }[];
}

const tq = (orgId: string) => 'orgId=' + encodeURIComponent(orgId);
export const trainingApi = {
  me: (orgId: string) => request<TrainingMe>('GET', '/api/v1/training/me?' + tq(orgId)),
  linkNationalId: (nationalId: string) => request<null>('POST', '/api/v1/training/national-id', { nationalId }),
  async upload(orgId: string, courseName: string, file: File): Promise<void> {
    const form = new FormData();
    form.append('courseName', courseName);
    form.append('file', file, file.name);
    const resp = await authedFetch('/api/v1/training/upload?' + tq(orgId), { method: 'POST', body: form });
    if (!resp.ok) await parse(resp);
  },
  summary: (orgId: string) => request<{ summary: TrainingSummaryRow[] }>('GET', '/api/v1/training/summary?' + tq(orgId)),
  overview: (orgId: string, fresh = false) => request<{ depts: TrainingDept[] }>('GET', '/api/v1/training/overview?' + tq(orgId) + (fresh ? '&fresh=1' : '')),
};

// API client for the SCP Talk Go server. The page and API share one origin.
// The access token lives only in memory; the refresh token is an HttpOnly
// cookie that page scripts cannot read.

export interface User {
  id: string;
  email: string;
  displayName: string;
  title: string;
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
}

export interface Participant {
  userId: string;
  displayName: string;
  response: 'pending' | 'accepted' | 'declined' | 'tentative' | string;
  role: 'member' | 'cohost' | string;
}

export interface LobbyEntry {
  userId: string;
  displayName: string;
  requestedAt: number;
}

export interface RoomSettings {
  lobbyEnabled?: boolean;
  locked?: boolean;
  screenShare?: 'all' | 'hosts';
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
  myResponse: string;
  participants: Participant[];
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

export interface ServerInfo {
  name: string;
  version: string;
  meetingConfigured: boolean;
  registrationMode: string;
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

async function request<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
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

export const api = {
  serverInfo: () => request<ServerInfo>('GET', '/api/v1/server-info'),
  orgs: () => request<Org[]>('GET', '/api/v1/orgs'),
  createOrg: (name: string) => request<Org>('POST', '/api/v1/orgs', { name }),
  joinOrg: (inviteCode: string) => request<Org>('POST', '/api/v1/orgs/join', { inviteCode }),
  org: (id: string) => request<Org>('GET', `/api/v1/orgs/${encodeURIComponent(id)}`),
  rotateInvite: (id: string) => request<Org>('POST', `/api/v1/orgs/${encodeURIComponent(id)}/invite-code`),
  members: (orgId: string) => request<Member[]>('GET', `/api/v1/orgs/${encodeURIComponent(orgId)}/members`),
  meetings: (from: number, to: number) => request<Meeting[]>('GET', `/api/v1/meetings?from=${from}&to=${to}`),
  meeting: (id: string) => request<Meeting>('GET', `/api/v1/meetings/${encodeURIComponent(id)}`),
  createMeeting: (m: MeetingInput) => request<Meeting>('POST', '/api/v1/meetings', m),
  updateMeeting: (id: string, m: MeetingInput) => request<Meeting>('PATCH', `/api/v1/meetings/${encodeURIComponent(id)}`, m),
  respond: (id: string, response: string) => request<Meeting>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/respond`, { response }),
  cancel: (id: string) => request<Meeting>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/cancel`),
  /** A grant, or {status:'waiting'} while the host has not admitted us yet. */
  join: (id: string) => request<JoinGrant | { status: 'waiting' }>('POST', `/api/v1/meetings/${encodeURIComponent(id)}/join`),
  lobby: (id: string) => request<LobbyEntry[]>('GET', `/api/v1/meetings/${encodeURIComponent(id)}/lobby`),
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
};

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof TypeError) return 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบเครือข่ายแล้วลองใหม่';
  return e instanceof Error ? e.message : String(e);
}

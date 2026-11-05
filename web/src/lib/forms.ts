import { request, freshAccessToken, type FormField } from './api';
export type SurveyStatus = 'draft' | 'open' | 'closed' | 'archived';
export type SurveyRole = 'respondent' | 'analyst' | 'manager';
export interface SurveyMember {
  userId: string;
  role: SurveyRole;
}
export interface SurveyInput {
  title: string;
  description: string;
  fields: FormField[];
  status: SurveyStatus;
  audience: 'org' | 'selected';
  allowMultiple: boolean;
  members: SurveyMember[];
}
export interface Survey extends Omit<SurveyInput, 'members'> {
  id: string;
  orgId: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  role: SurveyRole;
  canSubmit: boolean;
  responseCount: number;
  myResponseCount: number;
}
export interface SurveyResponse {
  id: string;
  userId: string;
  displayName: string;
  answers: Record<string, string>;
  submittedAt: number;
}
export interface SurveyResults {
  responses: SurveyResponse[];
  total: number;
  page: number;
  pageSize: number;
}
const path = (id: string) => '/api/v1/forms/' + encodeURIComponent(id);
export const forms = {
  list: (orgId: string) => request<Survey[]>('GET', '/api/v1/forms?orgId=' + encodeURIComponent(orgId)),
  get: (id: string) => request<{ form: Survey; members: SurveyMember[] }>('GET', path(id)),
  create: (orgId: string, form: SurveyInput) => request<{ form: Survey }>('POST', '/api/v1/forms', { orgId, ...form }),
  update: (id: string, form: SurveyInput) => request<{ form: Survey }>('PUT', path(id), form),
  submit: (id: string, answers: Record<string, string>, clientId: string) =>
    request<SurveyResponse>('POST', path(id) + '/responses', { answers, clientId }),
  responses: (id: string, page = 1, mine = false) =>
    request<SurveyResults>('GET', path(id) + '/responses?' + new URLSearchParams({ page: String(page), mine: mine ? '1' : '0' })),
  async export(id: string): Promise<Blob> {
    const token = await freshAccessToken();
    const response = await fetch(path(id) + '/responses?format=csv', {
      credentials: 'same-origin',
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    if (!response.ok) throw Error('คุณไม่มีสิทธิ์หรือไม่สามารถดาวน์โหลดผลลัพธ์ได้');
    return response.blob();
  },
};

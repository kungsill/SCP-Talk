import { describe, expect, it } from 'vitest';
import { activeTab } from './tabs';

describe('activeTab', () => {
  it('keeps the owning tab lit on inner pages', () => {
    expect(activeTab('/chats/abc')).toBe('/chats');
    expect(activeTab('/drive')).toBe('/docs');
    expect(activeTab('/wiki/space1')).toBe('/docs');
    expect(activeTab('/attendance')).toBe('/work');
    expect(activeTab('/approvals/new/t1')).toBe('/work');
    expect(activeTab('/me')).toBe('/me');
  });
  it('does not match by prefix alone', () => {
    expect(activeTab('/docsx')).toBeNull();
    expect(activeTab('/')).toBeNull();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { initEmbed } from './embed';

function memStore(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = v;
    },
  };
}

describe('embedded mode inside the app', () => {
  it('turns on from ?embed=1 and remembers it for the tab', () => {
    const mem = memStore();
    expect(initEmbed('?embed=1', mem, vi.fn())).toBe(true);
    expect(mem.getItem('scp.embed')).toBe('1');
  });

  it('selects the organization the app is showing', () => {
    const setOrg = vi.fn();
    initEmbed('?embed=1&org=o1', memStore(), setOrg);
    expect(setOrg).toHaveBeenCalledWith('o1');
  });

  it('stays on for later pages without the query', () => {
    expect(initEmbed('', memStore({ 'scp.embed': '1' }), vi.fn())).toBe(true);
  });

  it('works when storage is unavailable', () => {
    expect(initEmbed('?embed=1', null, vi.fn())).toBe(true);
  });

  it('ignores org without embed', () => {
    const setOrg = vi.fn();
    expect(initEmbed('?org=o1', memStore(), setOrg)).toBe(false);
    expect(setOrg).not.toHaveBeenCalled();
  });

  it('survives storage that throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(initEmbed('?embed=1', broken, vi.fn())).toBe(true);
    expect(initEmbed('', broken, vi.fn())).toBe(false);
  });
});

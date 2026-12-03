import { describe, expect, it } from 'vitest';
import { buildOf, isNewer } from './appversion';

const page = (js: string) => `<!doctype html><html><head><script type="module" crossorigin src="/assets/${js}"></script><link rel="stylesheet" href="/assets/index-RMh7k0yA.css"></head></html>`;

describe('a new version of the web app', () => {
  it('reads which build a page loads', () => {
    expect(buildOf(page('index-BV8G_TM8.js'))).toBe('index-BV8G_TM8.js');
    expect(buildOf(page('index--B-VFuY4.js'))).toBe('index--B-VFuY4.js');
    expect(buildOf('<script type="module" src="/src/main.tsx"></script>')).toBeNull(); // dev server
  });

  it('tells a newer build from the running one', () => {
    expect(isNewer('index-BV8G_TM8.js', page('index-Xy12ab34.js'))).toBe(true);
    expect(isNewer('index-BV8G_TM8.js', page('index-BV8G_TM8.js'))).toBe(false);
    expect(isNewer(null, page('index-Xy12ab34.js'))).toBe(false); // dev: never
    expect(isNewer('index-BV8G_TM8.js', '<html>502 Bad Gateway</html>')).toBe(false); // server down: not new
  });
});

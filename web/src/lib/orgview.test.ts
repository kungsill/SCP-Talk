import { describe, expect, it } from 'vitest';
import { deptTree, withSubDepts } from './orgview';

const d = (id: string, name: string, parentId: string | null = null, members = 0) => ({ id, name, parentId, members });

describe('deptTree', () => {
  it('lists departments parent first, children indented, by Thai name', () => {
    const tree = deptTree([d('u2', 'งานห้องยา', 'g1', 3), d('g1', 'กลุ่มงานเภสัชกรรม'), d('u1', 'งานคลัง', 'g1', 2), d('g0', 'กลุ่มการพยาบาล')]);
    expect(tree.map((x) => [x.name, x.depth])).toEqual([
      ['กลุ่มการพยาบาล', 0],
      ['กลุ่มงานเภสัชกรรม', 0],
      ['งานคลัง', 1],
      ['งานห้องยา', 1],
    ]);
  });
  it('keeps departments whose parent is missing, and survives a loop', () => {
    const tree = deptTree([d('a', 'ก', 'b'), d('b', 'ข', 'a'), d('c', 'ค', 'gone')]);
    expect(tree.map((x) => x.id).sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('withSubDepts', () => {
  it('includes every department under the chosen one', () => {
    const all = [d('g', 'กลุ่ม'), d('u1', 'งาน 1', 'g'), d('u2', 'งาน 2', 'u1'), d('x', 'อื่น')];
    expect([...withSubDepts(all, 'g')].sort()).toEqual(['g', 'u1', 'u2']);
    expect([...withSubDepts(all, 'x')]).toEqual(['x']);
  });
});

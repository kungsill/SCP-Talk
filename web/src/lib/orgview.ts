// Helpers for the organization page: the department tree.

export interface Dept {
  id: string;
  name: string;
  parentId?: string | null;
  members?: number;
}

/** Departments in tree order (parent, then its children by Thai name) with their depth. */
export function deptTree<T extends Dept>(depts: T[]): (T & { depth: number })[] {
  const ids = new Set(depts.map((x) => x.id));
  const byParent = new Map<string, T[]>();
  for (const x of depts) {
    const p = x.parentId && ids.has(x.parentId) ? x.parentId : '';
    byParent.set(p, [...(byParent.get(p) ?? []), x]);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'th'));
  const out: (T & { depth: number })[] = [];
  const seen = new Set<string>();
  const walk = (parent: string, depth: number) => {
    for (const x of byParent.get(parent) ?? []) {
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      out.push({ ...x, depth });
      walk(x.id, depth + 1);
    }
  };
  walk('', 0);
  // Departments caught in a parent loop never hang off the root: list them flat.
  for (const x of depts) if (!seen.has(x.id)) out.push({ ...x, depth: 0 });
  return out;
}

/** The department and everything under it. */
export function withSubDepts(depts: Dept[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const x of depts)
      if (x.parentId && out.has(x.parentId) && !out.has(x.id)) {
        out.add(x.id);
        grew = true;
      }
  }
  return out;
}

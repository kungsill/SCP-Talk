export type Dept = { id: string; name: string; parentId?: string | null };

/** Departments as an indented tree, in the order the organization keeps them. */
export function deptTree(list: Dept[]): { d: Dept; depth: number }[] {
  const kids = new Map<string, Dept[]>();
  for (const d of list) kids.set(d.parentId ?? '', [...(kids.get(d.parentId ?? '') ?? []), d]);
  const out: { d: Dept; depth: number }[] = [];
  const walk = (parent: string, depth: number) => {
    for (const d of kids.get(parent) ?? []) {
      out.push({ d, depth });
      walk(d.id, depth + 1);
    }
  };
  walk('', 0);
  return out;
}

/** Tick departments in the organization's tree (sub-departments are included by the server). */
export function DeptPicker({ depts, chosen, onChange, label = 'หน่วยงาน' }: { depts: Dept[]; chosen: Set<string>; onChange: (next: Set<string>) => void; label?: string }) {
  return (
    <div className="dept-pick" role="group" aria-label={label}>
      {deptTree(depts).map(({ d, depth }) => (
        <label key={d.id} className="check" style={{ paddingLeft: depth * 18 }}>
          <input
            type="checkbox"
            checked={chosen.has(d.id)}
            onChange={(e) => {
              const next = new Set(chosen);
              if (e.target.checked) next.add(d.id);
              else next.delete(d.id);
              onChange(next);
            }}
          />
          {d.name}
        </label>
      ))}
    </div>
  );
}

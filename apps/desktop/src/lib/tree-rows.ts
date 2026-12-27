// The explorer's tree as one flat list, so only the rows in view are mounted

import type { Routine, Schema, Table } from '@/bindings';

export type GroupKind = 'Views' | 'Procedures' | 'Functions';

/** `level`, `pos` and `size` give a screen reader the place in the tree that the flat list loses */
export type TreeRow = { key: string; schema: string; level: number; pos: number; size: number } & (
    | { type: 'schema'; open: boolean; count: number }
    | { type: 'group'; open: boolean; count: number; kind: GroupKind }
    | { type: 'table'; table: Table }
    | { type: 'routine'; routine: Routine }
    | { type: 'empty' }
);

export const matching = <T extends { name: string }>(items: T[], filter: string) =>
    filter ? items.filter((t) => t.name.toLowerCase().includes(filter)) : items;

/** The schema a database starts on: open in the tree, and where "New table…" puts one */
export const isDefaultSchema = (schema: string, database: string) => schema === database || ['public', 'dbo', 'main'].includes(schema);

/** Splits a list in one pass: those `test` keeps, then the rest */
function partition<T>(items: T[], test: (item: T) => boolean): [T[], T[]] {
    const yes: T[] = [];
    const no: T[] = [];
    for (const item of items) (test(item) ? yes : no).push(item);
    return [yes, no];
}

/**
 * Schema headings, each followed by its tables and then views, procedures and functions in closed
 * groups. `headings: false` (MySQL, whose schema is the database) lists one schema's rows bare.
 * Filtering drops schemas without a match and opens the rest
 */
export function treeRows(
    schemas: Schema[],
    options: { prefix: string; database: string; filter: string; headings: boolean; open: ReadonlyMap<string, boolean> },
): TreeRow[] {
    const { prefix, database, filter, headings, open } = options;
    const found = schemas
        .map((s) => ({
            name: s.name,
            empty: !s.tables.length && !s.routines.length,
            tables: matching(s.tables, filter),
            routines: matching(s.routines, filter),
        }))
        .filter((s) => !filter || s.tables.length || s.routines.length);
    const rows: TreeRow[] = [];
    found.forEach((s, at) => {
        const key = JSON.stringify([prefix, s.name]);
        if (headings) {
            const isOpen = !!filter || (open.get(key) ?? (schemas.length === 1 || isDefaultSchema(s.name, database)));
            rows.push({ type: 'schema', key, schema: s.name, level: 1, pos: at + 1, size: found.length, open: isOpen, count: s.tables.length });
            if (!isOpen) return;
        }
        const level = headings ? 2 : 1;
        const [views, plain] = partition(s.tables, (t) => t.view);
        const [procedures, functions] = partition(s.routines, (r) => r.procedure);
        const groups = [
            { kind: 'Views' as const, tables: views, routines: [] },
            { kind: 'Procedures' as const, tables: [], routines: procedures },
            { kind: 'Functions' as const, tables: [], routines: functions },
        ].filter((g) => g.tables.length || g.routines.length);
        const size = plain.length + groups.length;
        const add = (tables: Table[], routines: Routine[], level: number, size: number, from: number) => {
            tables.forEach((table, i) =>
                rows.push({ type: 'table', key: `${key}t${table.name}`, schema: s.name, level, pos: from + i + 1, size, table }),
            );
            routines.forEach((routine, i) =>
                rows.push({
                    type: 'routine',
                    key: `${key}r${routine.name}(${routine.args ?? ''})`,
                    schema: s.name,
                    level,
                    pos: from + i + 1,
                    size,
                    routine,
                }),
            );
        };
        if (s.empty) rows.push({ type: 'empty', key: `${key}empty`, schema: s.name, level, pos: 1, size: 1 });
        add(plain, [], level, size, 0);
        groups.forEach((g, i) => {
            const groupKey = `${key}g${g.kind}`;
            const isOpen = !!filter || (open.get(groupKey) ?? false);
            const count = g.tables.length + g.routines.length;
            rows.push({ type: 'group', key: groupKey, schema: s.name, level, pos: plain.length + i + 1, size, open: isOpen, count, kind: g.kind });
            if (isOpen) add(g.tables, g.routines, level + 1, count, 0);
        });
    });
    return rows;
}

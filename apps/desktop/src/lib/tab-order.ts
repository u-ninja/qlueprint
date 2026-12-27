type Tab = { id: string };
type Strip = { queries: Tab[]; tables: Tab[]; graphs: Tab[]; tabOrder: string[] };

/** The open tabs' ids as the strip shows them: in the order the person left them, new ones at the end. O(tabs) */
export function tabIds({ queries, tables, graphs, tabOrder }: Strip) {
    const open = new Set([...queries, ...tables, ...graphs].map((t) => t.id));
    // A Set keeps first positions, so the ones already placed don't move
    return [...new Set([...tabOrder.filter((id) => open.has(id)), ...open])];
}

/** `ids` with `id` moved to where `to` is; unchanged when either isn't there */
export function moveId(ids: string[], id: string, to: string) {
    const from = ids.indexOf(id);
    const at = ids.indexOf(to);
    if (from < 0 || at < 0) return ids;
    const next = ids.filter((x) => x !== id);
    next.splice(at, 0, id);
    return next;
}

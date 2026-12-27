// The connection and database the explorer and top bar show, and where new query tabs open.
// Pure, so the rules that keep a statement on the server it was written for can be tested.

export type Shown = { savedId: string; database: string | null };

/** The remembered connection while it's still in the workspace, else the first open one, else the first saved */
export function shownConnection(saved: readonly { id: string }[], open: readonly { savedId: string }[], picked: Shown | undefined) {
    const inList = (id: string) => saved.some((s) => s.id === id);
    if (picked && inList(picked.savedId)) return picked.savedId;
    return open.find((c) => inList(c.savedId))?.savedId ?? saved[0]?.id;
}

type Databases = { kind: string; database: string; databases: string[]; switchable: boolean; schemas: { name: string }[] };

/** What the top bar offers: MySQL's schemas are its databases; otherwise the server's, when it can switch */
export function databaseChoices(c: Databases) {
    if (c.kind === 'mysql') return c.schemas.map((s) => s.name);
    return c.switchable ? c.databases : [];
}

/** The remembered database while the connection still has it, else its own (MySQL with none: its first).
 * Not open: only what was remembered is known */
export function shownDatabase(savedId: string, c: Databases | undefined, picked: Shown | undefined): string | null {
    const wanted = picked?.savedId === savedId ? picked.database : null;
    if (!c) return wanted;
    const choices = databaseChoices(c);
    if (wanted !== null && choices.includes(wanted)) return wanted;
    if (c.database) return c.database;
    return c.kind === 'mysql' ? (choices[0] ?? null) : null;
}

type Target = { id: string; connectionId: string | null; database: string | null };

/** Where the tab on show points; undefined with no tab open, or a query tab with no connection yet */
export function tabTarget(s: { activeTab: string; queries: Target[]; tables: Target[]; graphs: Target[] }): Shown | undefined {
    const on = (t: Target) => t.id === s.activeTab;
    const tab = s.queries.find(on) ?? s.tables.find(on) ?? s.graphs.find(on);
    return tab?.connectionId ? { savedId: tab.connectionId, database: tab.database } : undefined;
}

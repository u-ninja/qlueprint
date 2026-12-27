import { databaseChoices, shownConnection, shownDatabase } from '@/lib/shown';
import { useConnections, type Connection } from './connections';
import { inShownWorkspace, useInWorkspace, useUi } from './ui';

/** Where a new query tab opens: the connection and database the top bar shows */
export function newTabTarget(): { connectionId: string | null; database: string | null } {
    const { saved, connections } = useConnections.getState();
    const { shown, workspace } = useUi.getState();
    const picked = shown[workspace];
    const savedId = shownConnection(
        saved.filter((s) => inShownWorkspace(s.id)),
        connections,
        picked,
    );
    if (!savedId) return { connectionId: null, database: null };
    const c = connections.find((c) => c.savedId === savedId);
    return { connectionId: savedId, database: shownDatabase(savedId, c, picked) };
}

/** The shown connection (saved entry, and `c` while it's open) and its shown database */
export function useShown() {
    const inWorkspace = useInWorkspace();
    const picked = useUi((s) => s.shown[s.workspace]);
    const all = useConnections((s) => s.saved);
    const connections = useConnections((s) => s.connections);
    const savedId = shownConnection(
        all.filter((s) => inWorkspace(s.id)),
        connections,
        picked,
    );
    const saved = all.find((s) => s.id === savedId);
    const c: Connection | undefined = connections.find((c) => c.savedId === savedId);
    const database = savedId ? shownDatabase(savedId, c, picked) : null;
    return { saved, c, database, choices: c ? databaseChoices(c) : [] };
}

/** A pick made while History, Settings and the like are up goes to the tables, where it shows */
function toTables() {
    const { view, setView } = useUi.getState();
    if (view !== 'workspace') setView('workspace');
}

/** Shows another of a connection's databases. No query tab changes */
export function showDatabase(savedId: string, database: string) {
    useUi.getState().show(savedId, database);
    toTables();
}

/** Shows a saved connection, connecting it if it isn't open. No query tab changes */
export function showConnection(savedId: string) {
    const { shown, workspace, show } = useUi.getState();
    if (shown[workspace]?.savedId !== savedId) show(savedId, null);
    toTables();
    const { connections, closed, open } = useConnections.getState();
    if (!connections.some((c) => c.savedId === savedId) && closed[savedId] !== 'connecting') void open(savedId);
}

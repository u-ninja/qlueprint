// The explorer's database and schema actions: one dialog, and what has to happen around the statement.
import { create } from 'zustand';
import { commands } from '@/bindings';
import { databaseSql, onDatabase, type DatabaseAction } from '@/lib/database-ddl';
import { within } from '@/lib/schema-graph';
import { useConnections, type Connection } from './connections';
import { editCount, useQuery } from './query';
import { useSchemaEdit } from './schema-edit';

export type DatabaseRequest = {
    connectionId: string;
    kind: Connection['kind'];
    op: DatabaseAction['op'];
    /** The database or schema acted on; '' when creating one */
    name: string;
    /** Where the statement runs; null (the connection's own) for database actions, never the one being changed */
    database: string | null;
};

type DatabaseActionsState = {
    /** The open dialog; `seq` gives each opening a fresh form */
    request: (DatabaseRequest & { seq: number }) | null;
    running: boolean;
    open: (request: DatabaseRequest) => void;
    close: () => void;
    /** Runs the action once: a second call while it runs does nothing and returns false */
    run: (action: DatabaseAction) => Promise<boolean>;
};

/** What a rename or drop takes down: a database, or one schema of the database it runs in */
function targetOf(request: DatabaseRequest) {
    return onDatabase(request.op) ? { database: request.name } : { database: request.database ?? '', schema: request.name };
}

/** Unsaved edits a rename or drop would throw away: cell edits in table tabs and staged schema changes */
export function lostEdits(request: DatabaseRequest) {
    if (!request.name) return 0;
    const { database, schema } = targetOf(request);
    const { tables, parked } = useQuery.getState();
    const cells = [tables, ...Object.values(parked).map((p) => p.tables)]
        .flat()
        .filter((t) => within(t, request.connectionId, database, schema))
        .reduce((n, t) => n + editCount(t), 0);
    return cells + useSchemaEdit.getState().countWithin(request.connectionId, database, schema);
}

let seq = 0;

export const useDatabaseActions = create<DatabaseActionsState>()((set, get) => ({
    request: null,
    running: false,
    open: (request) => set({ request: { ...request, seq: ++seq } }),
    close: () => set({ request: null }),
    run: async (action) => {
        const { request, running } = get();
        if (!request || running) return false;
        const { connectionId: id, kind } = request;
        const whole = onDatabase(action.op);
        const removes = action.op.startsWith('rename') || action.op.startsWith('drop');
        set({ running: true });
        try {
            const sql = databaseSql(kind, action);
            // Our own pool on it would otherwise count as someone connected
            if (whole && removes) await commands.closeDatabase(id, action.name);
            await commands.runQuery(crypto.randomUUID(), id, sql, request.database, true, false);
            if (removes) {
                const { database, schema } = targetOf(request);
                useQuery.getState().retarget(id, database, schema);
                useSchemaEdit.getState().discardWithin(id, database, schema);
                useSchemaEdit.getState().reload();
            }
            // The statement ran: a failed re-list shows on the connection, not as a failed action
            await useConnections
                .getState()
                .refresh(id, whole ? undefined : (request.database ?? undefined))
                .catch(() => {});
            return true;
        } finally {
            set({ running: false });
        }
    },
}));

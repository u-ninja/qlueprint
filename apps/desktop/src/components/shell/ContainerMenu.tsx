import { ContextMenuDestructiveItem, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut } from '@/components/ui/context-menu';
import { useConnections, type Connection } from '@/stores/connections';
import { useDatabaseActions, type DatabaseRequest } from '@/stores/database-actions';
import { useQuery } from '@/stores/query';
import { useSchemaEdit } from '@/stores/schema-edit';
import { schemasAreDatabases } from '@/lib/engines';
import { sameDatabase, supports } from '@/lib/database-ddl';
import { useCopy } from '@/lib/use-copy';
import { later } from './tree';

/** Opens a query tab on this connection (and database, when given) */
export function newQueryOn(connectionId: string, database?: string) {
    const q = useQuery.getState();
    q.newQuery();
    q.setConnectionId(connectionId);
    if (database !== undefined) q.setDatabase(database);
}

/** Opens the database and schema dialog for this connection */
export const openDatabaseAction = (c: Connection, op: DatabaseRequest['op'], name = '', database: string | null = null) =>
    useDatabaseActions.getState().open({ connectionId: c.id, kind: c.kind, op, name, database });

/** Lets a popover close first, so what opens returns focus to the button that opened the popover */
export type Leave = (run: () => void) => void;
const stay: Leave = (run) => run();

/** The menu of a database or schema row. `database` is where its queries run (MySQL: the schema itself) */
export function ContainerMenu(props: { c: Connection; database: string; name: string; schema?: string; onLeave?: Leave }) {
    const { c, database, name, schema, onLeave = stay } = props;
    const ask = (op: DatabaseRequest['op'], target = '', runsOn: string | null = null) =>
        later(() => onLeave(() => openDatabaseAction(c, op, target, runsOn)));
    const refresh = useConnections((s) => s.refresh);
    const config = useConnections((s) => s.saved.find((x) => x.id === c.savedId)?.config);
    const [, copy] = useCopy();
    // MySQL's schema rows are its databases
    const isDatabase = schema === undefined || schemasAreDatabases(c.kind);
    const noun = isDatabase ? 'database' : 'schema';
    // MySQL's current database is only the connection's when the saved settings name it
    const own = !schemasAreDatabases(c.kind) ? c.database : config && config.kind !== 'sqlite' ? (config.database ?? '') : '';
    const inUse = isDatabase && sameDatabase(c.kind, name, own);
    // Database actions run from the connection's own database, schema actions in theirs
    const runsIn = isDatabase ? null : database;
    const renameOp = isDatabase ? 'renameDatabase' : 'renameSchema';
    const dropOp = isDatabase ? 'dropDatabase' : 'dropSchema';
    const why = inUse && <ContextMenuShortcut>In use by this connection</ContextMenuShortcut>;
    return (
        <>
            <ContextMenuItem
                onSelect={() => {
                    newQueryOn(c.id, database);
                    onLeave(() => {});
                }}
            >
                New query here
            </ContextMenuItem>
            {schema !== undefined && (
                <ContextMenuItem
                    onSelect={() => {
                        useQuery.getState().openGraph(c.id, database, schema, null);
                        onLeave(() => {});
                    }}
                >
                    Show schema graph
                </ContextMenuItem>
            )}
            {/* MySQL lists its databases with the connection, so there the whole of it is read again */}
            <ContextMenuItem onSelect={() => void refresh(c.id, schemasAreDatabases(c.kind) ? undefined : database).catch(() => {})}>
                Refresh
            </ContextMenuItem>
            <ContextMenuSeparator />
            {schema !== undefined && (
                <ContextMenuItem
                    onSelect={later(() =>
                        onLeave(() => useSchemaEdit.getState().openEdit({ connectionId: c.id, database, schema }, { kind: 'createTable' }, true)),
                    )}
                >
                    New table…
                </ContextMenuItem>
            )}
            {schema === undefined && supports(c.kind, 'createSchema') && (
                <ContextMenuItem onSelect={ask('createSchema', '', name)}>New schema…</ContextMenuItem>
            )}
            {supports(c.kind, renameOp) && (
                <ContextMenuItem disabled={inUse} onSelect={ask(renameOp, name, runsIn)}>
                    Rename {noun}…{why}
                </ContextMenuItem>
            )}
            <ContextMenuItem onSelect={() => copy(name)}>Copy name</ContextMenuItem>
            {supports(c.kind, dropOp) && (
                <>
                    <ContextMenuSeparator />
                    <ContextMenuDestructiveItem disabled={inUse} onSelect={ask(dropOp, name, runsIn)}>
                        Drop {noun}…{why}
                    </ContextMenuDestructiveItem>
                </>
            )}
        </>
    );
}

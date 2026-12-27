import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ViewIcon, ProcedureIcon, SearchIcon, FunctionIcon, type Icon as Glyph } from '@/lib/icons';
import { schemasAreDatabases } from '@/lib/engines';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton, Spinner } from '@/components/ui/loading';
import { closedState, errorMessage, useConnections, type Connection } from '@/stores/connections';
import { useLocal } from '@/stores/local';
import { useSchemaEdit } from '@/stores/schema-edit';
import { useShown } from '@/stores/shown';
import { isDefaultSchema, matching, treeRows, type GroupKind, type TreeRow } from '@/lib/tree-rows';
import { cn, count } from '@/lib/utils';
import { ConnectDialog } from './ConnectDialog';
import { ContainerMenu } from './ContainerMenu';
import { RoutineRow, TableRow } from './TableRows';
import { BranchRow, FilterContext } from './tree';
import { TreeList } from './TreeList';

const note = 'h-7 truncate px-6 leading-7';

/** A database's loaded schemas: its own, or another one opened under "Show all databases" */
export function schemasOf(c: Connection, database: string) {
    return database === c.database ? c.schemas : (c.others[database] ?? []);
}

// Which schemas and groups were opened or closed, kept while the app runs: the explorer unmounts
// behind History and Settings, and when another database is shown
const openState = new Map<string, boolean>();

const groupIcons: Record<GroupKind, Glyph> = { Views: ViewIcon, Procedures: ProcedureIcon, Functions: FunctionIcon };

/** One schema row of the flat tree */
function Row({ c, database, row, filtering, onToggle }: { c: Connection; database: string; row: TreeRow; filtering: boolean; onToggle: () => void }) {
    const nested = row.level === 3 && 'pl-4';
    // MySQL has no schema heading to indent its tables under
    const bare = schemasAreDatabases(c.kind) && row.level === 1 && '[&>button]:pl-1';
    switch (row.type) {
        case 'schema':
            return (
                <BranchRow
                    label={row.schema}
                    meta={row.count || undefined}
                    open={row.open}
                    onToggle={onToggle}
                    disabled={filtering}
                    menu={<ContainerMenu c={c} database={database} name={row.schema} schema={row.schema} />}
                    className="text-xs font-medium text-fg3"
                />
            );
        case 'group': {
            const Icon = groupIcons[row.kind];
            return (
                <BranchRow
                    lead={<Icon className="size-4 flex-none text-fg3" aria-hidden />}
                    label={row.kind}
                    meta={row.count}
                    open={row.open}
                    onToggle={onToggle}
                    disabled={filtering}
                    className="text-fg2"
                />
            );
        }
        case 'table':
            return (
                <div className={cn(nested, bare)}>
                    <TableRow c={c} database={database} schema={row.schema} table={row.table} />
                </div>
            );
        case 'routine':
            return (
                <div className={nested || undefined}>
                    <RoutineRow c={c} database={database} schema={row.schema} routine={row.routine} />
                </div>
            );
        case 'empty':
            return <p className={cn(note, 'text-fg3')}>No tables</p>;
    }
}

/**
 * The shown database's schemas. Another Postgres database on the same server loads when first shown
 * (its pool is opened by Rust then), once: the store keeps them
 */
function DatabaseSchemas({ c, database, filter }: { c: Connection; database: string; filter: string }) {
    const loadOtherDatabase = useConnections((s) => s.loadOtherDatabase);
    const mysql = schemasAreDatabases(c.kind);
    // Memoized: MySQL's filtered copy would otherwise rebuild the rows on every render
    const schemas = useMemo(
        () => (mysql ? c.schemas.filter((s) => s.name === database) : database === c.database ? c.schemas : c.others[database]),
        [mysql, c, database],
    );
    const missing = !schemas;
    const [error, setError] = useState('');
    // Counts toggles, so the list is built again
    const [toggled, setToggled] = useState(0);
    const rows = useMemo(
        () => treeRows(schemas ?? [], { prefix: JSON.stringify([c.id, database]), database, filter, headings: !mysql, open: openState }),
        [schemas, c.id, database, filter, mysql, toggled],
    );
    useEffect(() => {
        if (missing && !error) loadOtherDatabase(c.id, database).catch((err) => setError(errorMessage(err)));
    }, [missing, error, loadOtherDatabase, c.id, database]);

    if (!schemas)
        return error ? (
            <div className="flex flex-col items-start gap-2 px-3.5 py-1">
                <p role="alert" className="wrap-anywhere text-xs text-danger">
                    {error}
                </p>
                <Button variant="ghost" onClick={() => setError('')}>
                    Try again
                </Button>
            </div>
        ) : (
            <div role="status" aria-label="Loading tables" className="flex flex-col gap-3 px-3.5 py-2">
                {['w-24', 'w-32', 'w-20'].map((w) => (
                    <Skeleton key={w} className={w} />
                ))}
            </div>
        );

    const empty = schemas.every((s) => !s.tables.length && !s.routines.length);
    const target = schemas.find((s) => isDefaultSchema(s.name, database)) ?? schemas[0];
    const found = filter ? schemas.reduce((n, s) => n + matching(s.tables, filter).length + matching(s.routines, filter).length, 0) : 0;
    return (
        <>
            {filter && (
                <p role="status" className="px-2.5 pb-1 text-xs text-fg4">
                    {found ? count(found, 'match', 'matches') : 'No tables match'}
                </p>
            )}
            {empty && !filter && (
                <div className="flex flex-col items-start gap-2 px-3.5 pb-2">
                    <p className="text-fg3">No tables in this database yet.</p>
                    {target && (
                        <Button
                            variant="ghost"
                            onClick={() =>
                                useSchemaEdit
                                    .getState()
                                    .openEdit({ connectionId: c.id, database, schema: target.name }, { kind: 'createTable' }, true)
                            }
                        >
                            New table…
                        </Button>
                    )}
                </div>
            )}
            <TreeList rows={rows} filter={filter}>
                {(row) => (
                    <Row
                        c={c}
                        database={database}
                        row={row}
                        filtering={!!filter}
                        onToggle={() => {
                            openState.set(row.key, !('open' in row && row.open));
                            setToggled((n) => n + 1);
                        }}
                    />
                )}
            </TreeList>
        </>
    );
}

/** The shown database's tables, with a filter by name; or how to get to some */
export function Explorer() {
    const { saved, c, database: shown } = useShown();
    // A connection that names no database (MySQL without one has none to show)
    const database = shown ?? (c && !schemasAreDatabases(c.kind) ? c.database : null);
    const closed = useConnections((s) => (saved ? s.closed[saved.id] : undefined));
    const setCreateOpen = useLocal((s) => s.setCreateOpen);
    const [query, setQuery] = useState('');
    // The box keeps up with typing; the tree filters behind it
    const filter = useDeferredValue(query.trim().toLowerCase());

    if (!saved)
        return (
            <div className="flex flex-col items-start gap-3 px-3.5 py-3">
                <p className="text-fg3">No connections yet. Connect to a database or create a local one to see it here.</p>
                <div className="flex flex-col items-start gap-1.5">
                    <ConnectDialog>
                        <Button variant="ghost">New connection</Button>
                    </ConnectDialog>
                    <Button variant="ghost" onClick={() => setCreateOpen(true)}>
                        Create local database
                    </Button>
                </div>
            </div>
        );

    if (!c) {
        const state = closedState(closed);
        return (
            <div className="flex flex-col items-start gap-2 px-3.5 py-3">
                <p className="max-w-full truncate font-medium" title={saved.label}>
                    {saved.label}
                </p>
                {state === 'connecting' ? (
                    <p role="status" className="flex items-center gap-2 text-fg3">
                        <Spinner className="size-3" /> Connecting…
                    </p>
                ) : (
                    <>
                        {typeof closed === 'object' ? (
                            <p role="alert" className="max-w-full wrap-anywhere text-xs text-danger">
                                {closed.error}
                            </p>
                        ) : (
                            <p className="text-fg3">Not connected</p>
                        )}
                        <Button variant="ghost" onClick={() => void useConnections.getState().open(saved.id)}>
                            {state === 'failed' ? 'Try again' : 'Connect'}
                        </Button>
                    </>
                )}
            </div>
        );
    }

    return (
        <FilterContext value={filter}>
            <div role="search" className="sticky top-0 z-10 bg-shell px-1.5 pt-2 pb-1.5">
                <div className="relative">
                    <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-fg4" aria-hidden />
                    <Input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
                        placeholder="Filter tables…"
                        autoComplete="off"
                        aria-label="Filter tables and views by name"
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                        className="pl-7"
                    />
                </div>
            </div>
            {database === null ? (
                <p className="px-3.5 py-1 text-fg3">No database on this server yet. Create one from the database button in the top bar.</p>
            ) : (
                <DatabaseSchemas key={JSON.stringify([c.id, database])} c={c} database={database} filter={filter} />
            )}
        </FilterContext>
    );
}

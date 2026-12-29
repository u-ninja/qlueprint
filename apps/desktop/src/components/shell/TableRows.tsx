import { useEffect, useRef } from 'react';
import { FunctionIcon, ProcedureIcon, TableIcon, ViewIcon } from '@/lib/icons';
import { commands, type Routine, type Table } from '@/bindings';
import { ContextMenuDestructiveItem, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut } from '@/components/ui/context-menu';
import { errorMessage, type Connection } from '@/stores/connections';
import { qualifiedName, selectSql, useQuery } from '@/stores/query';
import { useSchemaEdit } from '@/stores/schema-edit';
import { useUi, type Inspected } from '@/stores/ui';
import { databaseOf } from '@/lib/engines';
import { cn, count, formatBytes } from '@/lib/utils';
import { useCopy } from '@/lib/use-copy';
import { newQueryOn } from './ContainerMenu';
import { useImport } from '@/stores/import';
import { Highlight, later, chosen, row, RowMenu } from './tree';

// How long a click waits to see if it's the start of a double-click (the usual system default is about this)
const DOUBLE_CLICK_MS = 250;

/** A table or view. Double-click (or Enter) shows its rows; right-click for more */
export function TableRow({ c, database, schema, table }: { c: Connection; database: string; schema: string; table: Table }) {
    const openTable = useQuery((s) => s.openTable);
    const [, copy] = useCopy();
    const db = databaseOf(c.kind, database, schema);
    const open = () => void openTable(c.id, db, schema, table.name);
    const inspect = useUi((s) => s.inspect);
    // A single click inspects only once it's clear no second click follows: the first click of a
    // double-click would otherwise open the inspector as well as the table
    const clickTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(clickTimer.current), []);
    const isThis = (t: Inspected) => t.connectionId === c.id && t.database === db && t.schema === schema && t.table === table.name;
    // One row is marked: the table in the inspector while that shows, else the one in the active tab
    const inspected = useUi((s) => (s.inspectorOpen && !s.changesOpen && s.inspected ? isThis(s.inspected) : null));
    const opened = useQuery((s) => {
        const tab = s.tables.find((t) => t.id === s.activeTab);
        return !!tab && isThis(tab);
    });
    const current = inspected ?? opened;
    const Icon = table.view ? ViewIcon : TableIcon;
    const target = { connectionId: c.id, database: db, schema };
    /** Table changes wait in the Changes panel, opened so they're seen */
    const stage = (op: 'emptyTable' | 'dropTable') => () => {
        useSchemaEdit.getState().stage(target, { op, table: table.name });
        useUi.getState().setChangesOpen(true);
    };
    const size = table.sizeBytes ?? null;
    const sizeText = size === null ? null : formatBytes(size);
    const title = `${table.name}${table.view ? ' (view)' : ''}${size === null ? '' : ` · ${sizeText} (${count(size, 'byte')})`}`;

    return (
        <RowMenu
            menu={
                <>
                    <ContextMenuItem onSelect={open}>
                        Open data
                        <ContextMenuShortcut>Double-click</ContextMenuShortcut>
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => inspect({ connectionId: c.id, database: db, schema, table: table.name })}>
                        {table.view ? 'Show in inspector' : 'Edit structure…'}
                        <ContextMenuShortcut>Click</ContextMenuShortcut>
                    </ContextMenuItem>
                    {!table.view && (
                        <ContextMenuItem onSelect={() => useQuery.getState().openGraph(c.id, db, schema, table.name)}>View graph</ContextMenuItem>
                    )}
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => copy(table.name)}>Copy name</ContextMenuItem>
                    <ContextMenuItem onSelect={() => copy(qualifiedName(c.kind, schema, table.name))}>Copy qualified name</ContextMenuItem>
                    <ContextMenuItem onSelect={() => copy(selectSql(c.kind, schema, table.name))}>Copy SELECT statement</ContextMenuItem>
                    {!table.view && (
                        <>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                                onSelect={later(() => useImport.getState().open({ id: c.id, database: db, schema, table: table.name }))}
                            >
                                Import CSV…
                            </ContextMenuItem>
                            <ContextMenuItem
                                onSelect={later(() => useSchemaEdit.getState().openEdit(target, { kind: 'renameTable', table: table.name }, true))}
                            >
                                Rename table…
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={stage('emptyTable')}>Empty table</ContextMenuItem>
                            <ContextMenuDestructiveItem onSelect={stage('dropTable')}>Drop table</ContextMenuDestructiveItem>
                        </>
                    )}
                </>
            }
        >
            <button
                // One click shows it in the inspector, two open its rows
                onClick={(e) => {
                    clearTimeout(clickTimer.current);
                    if (e.detail > 1) return;
                    clickTimer.current = setTimeout(() => inspect({ connectionId: c.id, database: db, schema, table: table.name }), DOUBLE_CLICK_MS);
                }}
                onDoubleClick={() => {
                    clearTimeout(clickTimer.current);
                    open();
                }}
                onKeyDown={(e) => e.key === 'Enter' && open()}
                aria-current={current || undefined}
                className={cn(row, 'w-full pl-6 text-left focus-visible:bg-hover data-[state=open]:bg-hover', current && chosen)}
                title={title}
            >
                <Icon className="size-4 flex-none text-fg3" aria-label={table.view ? 'View' : 'Table'} />
                <span className="truncate">
                    <Highlight text={table.name} />
                </span>
                {sizeText && (
                    <span className="ml-auto flex-none pr-1 text-xs font-normal text-fg3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
                        {sizeText}
                    </span>
                )}
            </button>
        </RowMenu>
    );
}

/** Opens a query tab on its definition: double-click, Enter or its menu */
export function RoutineRow(props: { c: Connection; database: string; schema: string; routine: Routine }) {
    const { c, database, schema, routine } = props;
    const Icon = routine.procedure ? ProcedureIcon : FunctionIcon;
    const [, copy] = useCopy();
    const db = databaseOf(c.kind, database, schema);
    const open = async () => {
        let sql: string;
        try {
            sql = await commands.routineDefinition(c.id, db || null, schema, routine.name, routine.procedure, routine.args ?? null);
        } catch (err) {
            sql = `-- Couldn’t load ${schema}.${routine.name}: ${errorMessage(err)}`;
        }
        newQueryOn(c.id, db);
        useQuery.getState().setSql(sql);
    };
    const label = routine.args == null ? routine.name : `${routine.name}(${routine.args})`;
    return (
        <RowMenu
            menu={
                <>
                    <ContextMenuItem onSelect={() => void open()}>
                        Open definition
                        <ContextMenuShortcut>Double-click</ContextMenuShortcut>
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => copy(routine.name)}>Copy name</ContextMenuItem>
                    <ContextMenuItem onSelect={() => copy(qualifiedName(c.kind, schema, routine.name))}>Copy qualified name</ContextMenuItem>
                </>
            }
        >
            <button
                onDoubleClick={() => void open()}
                onKeyDown={(e) => e.key === 'Enter' && void open()}
                className={cn(row, 'w-full pl-6 text-left focus-visible:bg-hover data-[state=open]:bg-hover')}
                title={`${label} · double-click to open its definition`}
            >
                <Icon className="size-4 flex-none text-fg3" aria-label={routine.procedure ? 'Procedure' : 'Function'} />
                <span className="truncate">
                    <Highlight text={routine.name} />
                    {routine.args != null && <span className="text-fg4">({routine.args})</span>}
                </span>
            </button>
        </RowMenu>
    );
}

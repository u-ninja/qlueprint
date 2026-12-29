import { memo, useDeferredValue, useId, useMemo, useRef, useState } from 'react';
import { CheckIcon, ExpandIcon, ProblemIcon, NullIcon, EditIcon, SearchIcon, UndoIcon, CloseIcon, SqlIcon } from '@/lib/icons';
import { useShallow } from 'zustand/react/shallow';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button, iconButton } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { EngineLogo } from '@/components/shell/engine-logos';
import { useConnections, type Connection } from '@/stores/connections';
import { editCount, editPlan, totalEdits, useQuery, type RowEdit, type TableTab } from '@/stores/query';
import { SqlPreview, type SqlItem } from './SqlPreview';
import { useUi } from '@/stores/ui';
import { pendingTargets, useSchemaEdit } from '@/stores/schema-edit';
import { cellText } from '@/lib/cell-field';
import { targetKey } from '@/lib/schema-graph';
import { SchemaChanges } from '@/components/diagram/SchemaChanges';
import { useEnter } from '@/lib/spring';
import { cn, count, saveShortcut } from '@/lib/utils';
import { CellEditor, NullMark, type CellField } from './CellEditor';
import { diff, parseJson, PRETTY, serialize } from '@/lib/json-doc';
import { JsonView } from './JsonEditor';
import { useTableEditing } from './ResultsPanel';

// Hidden until the change is hovered or holds focus, so a keyboard user still reaches every action
const reveal = 'opacity-0 transition-opacity group-hover/change:opacity-100 group-focus-within/change:opacity-100 [@media(hover:none)]:opacity-100';

// Rows listed per table; a fill down a big table can stage thousands, and each row is several elements
const SHOWN_ROWS = 200;
// Below this many changes the list is short enough to scan without a filter
const FILTER_AT = 20;
// Up to this many rows slide in one by one; a bigger section only slides in as a whole
const ANIMATED_ROWS = 20;

type Cell = NonNullable<TableTab['focus']>;
type Columns = Map<string, CellField | undefined>;

/** Shows a table tab, with one cell selected in its grid when `cell` is given */
function showTab(id: string, cell?: Cell) {
    useQuery.getState().focusCell(id, cell ?? null);
    // The audit log takes the workspace's place
    const ui = useUi.getState();
    if (ui.view === 'audit') ui.setView('workspace');
}

/** The SQL Save will run for `rows` (a row's key and edit), each with where to find it in the grid. Built when the preview opens */
function previewItems(tab: TableTab, kind: Connection['kind'], rows: [string, RowEdit][]): SqlItem[] {
    const columns = tab.outcome?.ok ? tab.outcome.output.columns : [];
    const keys = new Map(rows.map(([key, row]) => [row, key]));
    return editPlan(kind, tab.schema, tab.table, columns, [...keys.keys()]).map(({ row, sql }) => ({
        sql,
        // A deleted row has no changed cell to land on
        show: () => showTab(tab.id, { row: keys.get(row)!, column: row.op === 'delete' ? '' : (Object.keys(row.changes)[0] ?? '') }),
    }));
}

/** A cell value as the grid shows it: NULL is a marker, not text */
function Value({ value }: { value: string | null }) {
    if (value === null) return <NullMark />;
    if (value === '') return <span className="text-fg4">empty</span>;
    return <>{value}</>;
}

/** Discarding can't be undone, so it asks first */
function DiscardButton({
    label,
    title,
    description,
    disabled,
    onConfirm,
}: {
    label: string;
    title: string;
    description: string;
    disabled: boolean;
    onConfirm: () => void;
}) {
    return (
        <AlertDialog>
            <AlertDialogTrigger asChild>
                <Button variant="ghost" disabled={disabled} aria-label={title.replace(/\?$/, '')}>
                    {label}
                </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    <AlertDialogDescription>{description}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>Keep editing</AlertDialogCancel>
                    <AlertDialogAction variant="destructive-solid" onClick={onConfirm}>
                        Discard changes
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

// Changed paths shown per value; the rest are in the full text
const SHOWN_PATHS = 8;

/** What changed inside a JSON value, path by path, with both documents on demand; `whole` when either isn't one */
function jsonChanges(from: string | null, to: string | null) {
    if (from === null || to === null) return undefined;
    const a = parseJson(from);
    const b = parseJson(to);
    return a.ok && b.ok ? { ...diff(a.root, b.root), a: a.root, b: b.root } : undefined;
}

function JsonChangeList({ found }: { found: NonNullable<ReturnType<typeof jsonChanges>> }) {
    const [full, setFull] = useState(false);
    const { changes, more, a, b } = found;
    const hidden = changes.length - SHOWN_PATHS;
    return (
        <>
            <ul>
                {changes.slice(0, SHOWN_PATHS).map((c, i) => (
                    <li key={i} className="flex items-baseline gap-1.5">
                        <span aria-hidden className="size-1.5 flex-none self-center rounded-full bg-pencil" />
                        <span className="min-w-0 font-data wrap-anywhere">
                            <span className="font-medium">{c.path || 'value'}</span>{' '}
                            {c.from === undefined ? (
                                <>
                                    <span className="font-ui text-fg3">added</span> <ins className="text-pencil-text no-underline">{c.to}</ins>
                                </>
                            ) : c.to === undefined ? (
                                <>
                                    <span className="font-ui text-fg3">removed</span> <del className="text-fg4 decoration-pencil">{c.from}</del>
                                </>
                            ) : (
                                <>
                                    <del className="text-fg4 decoration-pencil">{c.from}</del>
                                    <span aria-hidden className="text-fg4">
                                        {' → '}
                                    </span>
                                    <span className="sr-only"> is now </span>
                                    <ins className="text-pencil-text no-underline">{c.to}</ins>
                                </>
                            )}
                        </span>
                    </li>
                ))}
            </ul>
            {!changes.length && <p className="text-fg3">Only the layout differs</p>}
            {(hidden > 0 || more) && <p className="text-fg3">and {more ? 'many more' : `${hidden.toLocaleString()} more`}</p>}
            <button
                type="button"
                aria-expanded={full}
                onClick={() => setFull(!full)}
                className="rounded-sm text-fg3 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
            >
                {full ? 'Hide full text' : 'Show full text'}
            </button>
            {full &&
                (
                    [
                        ['Was', a],
                        ['Now', b],
                    ] as const
                ).map(([label, root]) => (
                    <div key={label} className="mt-1">
                        <p className="text-fg3">{label}</p>
                        <pre className="max-h-48 overflow-auto rounded-md bg-fill px-2 py-1 font-data wrap-anywhere whitespace-pre-wrap select-text">
                            <JsonView text={serialize(root, PRETTY)} />
                        </pre>
                    </div>
                ))}
        </>
    );
}

/** One changed column: its name, the loaded value struck through, the staged one below it */
function ChangeLine({
    tabId,
    rowKey,
    row,
    column,
    field,
    disabled,
}: {
    tabId: string;
    rowKey: string;
    row: RowEdit;
    column: string;
    field: CellField | undefined;
    disabled: boolean;
}) {
    const [editing, setEditing] = useState(false);
    const { from, to } = row.changes[column];
    // Staging a cell's loaded value takes its change back
    const set = (value: string | null) => useQuery.getState().stageEdits(tabId, [{ pk: row.pk, column, from, to: value }]);
    const canEdit = !!field && !field.readOnly && !disabled;
    const isJson = field?.type === 'json';
    const found = useMemo(() => (isJson && row.op !== 'insert' ? jsonChanges(from, to) : undefined), [isJson, row.op, from, to]);

    return (
        <li className="group/change grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] items-start gap-x-2 py-1">
            <button
                type="button"
                onClick={() => showTab(tabId, { row: rowKey, column })}
                title={`Show ${column} in the grid`}
                className="truncate rounded-sm text-left text-xs leading-5 text-fg3 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
            >
                {column}
            </button>
            <div className="min-w-0 text-xs leading-5">
                {/* A new row has no old value */}
                {row.op !== 'insert' && !found && (
                    <del title={from ?? 'NULL'} className="block truncate font-data text-fg4 decoration-pencil">
                        <span className="sr-only">was </span>
                        <Value value={cellText(from, field?.options)} />
                    </del>
                )}
                {found && <JsonChangeList found={found} />}
                {editing && field ? (
                    <CellEditor
                        value={to}
                        field={field}
                        onDone={(value) => {
                            setEditing(false);
                            if (value !== undefined) set(value);
                        }}
                        className="h-5 w-full min-w-0 rounded-sm bg-elev px-1 text-foreground ring-1 ring-ring outline-none"
                    />
                ) : found ? null : (
                    <ins className="flex min-w-0 items-center gap-1.5 font-data text-pencil-text no-underline">
                        {/* The grid's staged-cell dot, so the two read as the same thing */}
                        <span aria-hidden className="size-1.5 flex-none rounded-full bg-pencil" />
                        <span className="sr-only">now </span>
                        <button
                            type="button"
                            disabled={!canEdit}
                            onClick={() => setEditing(true)}
                            title={to ?? 'NULL'}
                            className="min-w-0 truncate rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70 enabled:hover:bg-hover"
                        >
                            <Value value={cellText(to, field?.options)} />
                        </button>
                    </ins>
                )}
            </div>
            <div className={cn('flex items-center', reveal)}>
                {canEdit && (
                    <button type="button" onClick={() => setEditing(true)} aria-label={`Edit ${column}`} title="Edit" className={iconButton}>
                        <EditIcon className="size-3.5" aria-hidden />
                    </button>
                )}
                {canEdit && to !== null && field.nullable && (
                    <button type="button" onClick={() => set(null)} aria-label={`Set ${column} to NULL`} title="Set to NULL" className={iconButton}>
                        <NullIcon className="size-3.5" aria-hidden />
                    </button>
                )}
                <button
                    type="button"
                    disabled={disabled}
                    onClick={() => set(from)}
                    aria-label={`Revert ${column}`}
                    title={`Revert ${column}`}
                    className={cn(iconButton, 'disabled:opacity-40')}
                >
                    <UndoIcon className="size-3.5" aria-hidden />
                </button>
            </div>
        </li>
    );
}

/** One row's changes, under its primary key. Unchanged rows keep their objects, so memo skips them */
const RowCard = memo(function RowCard({
    tabId,
    kind,
    rowKey,
    row,
    only,
    fields,
    disabled,
    still,
}: {
    tabId: string;
    /** The connection's engine, when it's open: without it there is no SQL to show */
    kind: Connection['kind'] | undefined;
    rowKey: string;
    row: RowEdit;
    /** The columns a filter matched; all of them when undefined */
    only: string[] | undefined;
    fields: Columns;
    disabled: boolean;
    /** Arrives without sliding in (read on mount) */
    still: boolean;
}) {
    const ref = useRef<HTMLLIElement>(null);
    useEnter(ref, { x: 8, skip: still });
    // A deleted row's cell changes are dropped on save, so they aren't listed
    const columns = row.op === 'delete' ? [] : (only ?? Object.keys(row.changes));
    const pk = row.pk.map(([c, v]) => `${c} ${v}`).join(' · ');
    const key = row.op === 'insert' ? 'New row' : row.op === 'delete' ? `Delete ${pk}` : pk;
    const revertRow = () => useQuery.getState().revertRow(tabId, rowKey);

    return (
        <li ref={ref} className="px-3.5 py-2">
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={() => showTab(tabId, { row: rowKey, column: columns[0] ?? '' })}
                    title="Show this row in the grid"
                    className="min-w-0 truncate rounded-sm text-xs text-fg2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                    {key}
                </button>
                {kind && (
                    <SqlPreview
                        trigger={
                            <button
                                type="button"
                                aria-label={`View the SQL for ${key}`}
                                title="View the SQL"
                                className={cn(iconButton, 'ml-auto', reveal)}
                            >
                                <SqlIcon className="size-3.5" aria-hidden />
                            </button>
                        }
                        build={() => {
                            // Read when it opens, so the row card's props stay what memo compares
                            const tab = useQuery.getState().tables.find((t) => t.id === tabId);
                            return tab ? previewItems(tab, kind, [[rowKey, row]]) : [];
                        }}
                    />
                )}
                <button
                    type="button"
                    disabled={disabled}
                    onClick={revertRow}
                    aria-label={`Revert every change to ${key}`}
                    title="Revert this row"
                    className={cn(iconButton, kind ? 'disabled:opacity-40' : 'ml-auto disabled:opacity-40')}
                >
                    <UndoIcon className="size-3.5" aria-hidden />
                </button>
            </div>
            <ul>
                {columns.map((column) => (
                    <ChangeLine key={column} tabId={tabId} rowKey={rowKey} row={row} column={column} field={fields.get(column)} disabled={disabled} />
                ))}
            </ul>
        </li>
    );
});

type Shown = { key: string; row: RowEdit; only?: string[] };

/** The rows (and within them, the columns) a lowercased filter matches; every row when it's empty */
function matching(tab: TableTab, q: string): Shown[] {
    const rows = Object.entries(tab.edits);
    if (!q || tab.table.toLowerCase().includes(q)) return rows.map(([key, row]) => ({ key, row }));
    const has = (v: string | null) => v !== null && v.toLowerCase().includes(q);
    return rows.flatMap(([key, row]) => {
        const only = Object.entries(row.changes)
            .filter(([column, { from, to }]) => has(column) || has(from) || has(to))
            .map(([column]) => column);
        // A new row's key is made up: nothing to find it by
        const pk = row.op !== 'insert' && row.pk.some(([, v]) => has(v));
        return pk ? [{ key, row }] : only.length ? [{ key, row, only }] : [];
    });
}

/** One table tab's staged edits, row by row, with its own Save and Discard */
function TableChanges({ tab, shown, busy, filtering }: { tab: TableTab; shown: Shown[]; busy: boolean; filtering: boolean }) {
    const ref = useRef<HTMLElement>(null);
    useEnter(ref, { x: 8 });
    const listId = useId();
    const [collapsed, setCollapsed] = useState(false);
    const open = filtering || !collapsed;
    const connection = useConnections((s) => s.connections.find((c) => c.id === tab.connectionId));
    const { fields } = useTableEditing(tab);
    const columns = tab.outcome?.ok ? tab.outcome.output.columns : undefined;
    const byName: Columns = useMemo(() => new Map(columns?.map((c, i) => [c.name, fields?.[i]])), [columns, fields]);
    const n = editCount(tab);
    const disabled = busy || tab.saving;
    // MySQL's schema is its database: name it once
    const where = [tab.database !== tab.schema && tab.database, tab.schema, connection?.label].filter(Boolean).join(' · ');

    return (
        <section ref={ref} aria-label={`Changes to ${tab.table}`} className="pb-3">
            <header className="flex items-center gap-1 py-2 pr-2 pl-2">
                <button
                    type="button"
                    onClick={() => setCollapsed(!collapsed)}
                    disabled={filtering}
                    aria-expanded={open}
                    aria-controls={listId}
                    aria-label={`${open ? 'Collapse' : 'Expand'} ${tab.table}`}
                    className={cn(iconButton, 'disabled:opacity-40')}
                >
                    <ExpandIcon className={cn('size-3.5 transition-transform ease-spring', open && 'rotate-90')} aria-hidden />
                </button>
                <button
                    type="button"
                    onClick={() => showTab(tab.id)}
                    title={`Show ${tab.schema}.${tab.table}`}
                    className="flex min-h-6 min-w-0 flex-1 items-center gap-2 rounded-sm px-1 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                    {connection && <EngineLogo id={connection.kind} className="size-4 flex-none" />}
                    <span className="min-w-0">
                        <span className="flex items-baseline gap-1.5">
                            <span className="truncate text-[14px] font-medium">{tab.table}</span>
                            <span className="flex-none text-xs text-fg4">{n.toLocaleString()}</span>
                        </span>
                        <span className="block truncate text-xs text-fg3">{where}</span>
                    </span>
                </button>
                {connection && (
                    <SqlPreview
                        trigger={
                            <Button variant="ghost" aria-label={`View the SQL Save will run for ${tab.table}`}>
                                View SQL
                            </Button>
                        }
                        build={() => previewItems(tab, connection.kind, Object.entries(tab.edits))}
                    />
                )}
                <DiscardButton
                    label="Discard"
                    title={`Discard ${count(n, 'change')} to ${tab.table}?`}
                    description={`The edits you haven’t saved to ${tab.table} are thrown away. The database isn’t touched.`}
                    disabled={disabled}
                    onConfirm={() => useQuery.getState().discardEdits(tab.id)}
                />
                {/* Secondary: Save all in the footer is the panel's one accent */}
                <Button
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => void useQuery.getState().saveEdits(tab.id)}
                    aria-label={`Save ${count(n, 'change')} to ${tab.table}`}
                >
                    {tab.saving ? 'Saving…' : 'Save'}
                </Button>
            </header>

            {tab.editsError && (
                <div role="alert" className="mx-3 mb-2 flex gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs">
                    <ProblemIcon className="mt-0.5 size-3.5 flex-none text-danger" aria-hidden />
                    <div className="min-w-0">
                        <p className="text-foreground wrap-anywhere">{tab.editsError}</p>
                        <p className="mt-1 text-fg3">Nothing was written and your changes are still here. Fix them, then save again.</p>
                    </div>
                </div>
            )}

            {open && (
                <ol id={listId}>
                    {shown.slice(0, SHOWN_ROWS).map(({ key, row, only }) => (
                        <RowCard
                            key={key}
                            tabId={tab.id}
                            kind={connection?.kind}
                            rowKey={key}
                            row={row}
                            only={only}
                            fields={byName}
                            disabled={disabled}
                            still={shown.length > ANIMATED_ROWS}
                        />
                    ))}
                    {shown.length > SHOWN_ROWS && (
                        <li className="px-3.5 py-2 text-xs text-fg3">
                            and {count(shown.length - SHOWN_ROWS, 'more row')}, saved or discarded with the rest
                        </li>
                    )}
                </ol>
            )}
        </section>
    );
}

type Report = { results: { name: string; saved: boolean }[]; edits: TableTab['edits'][] };

/** Every table tab's unsaved edits, grouped by table in tab order. Takes the inspector's place on the right */
export function ChangesPanel() {
    // Same tab objects until a table changes, so typing in the editor doesn't re-render this
    const tabs = useQuery(useShallow((s) => s.tables.filter((t) => editCount(t) > 0)));
    const setChangesOpen = useUi((s) => s.setChangesOpen);
    // Schema edits staged from the graph, the inspector or a grid, by schema
    const staged = useSchemaEdit((s) => s.changes);
    const pending = useMemo(() => pendingTargets({ changes: staged }), [staged]);
    const [saving, setSaving] = useState<{ name: string; at: number; of: number } | null>(null);
    const [report, setReport] = useState<Report | null>(null);
    const [filter, setFilter] = useState('');
    const q = useDeferredValue(filter.trim().toLowerCase());
    const total = totalEdits({ tables: tabs });
    const filtering = total >= FILTER_AT && q !== '';
    const sections = useMemo(
        () => tabs.map((tab) => ({ tab, shown: matching(tab, filtering ? q : '') })).filter((s) => s.shown.length),
        [tabs, q, filtering],
    );
    // The last Save all's results stay up until any change is staged, reverted or saved after it
    const results = report && report.edits.length === tabs.length && tabs.every((t, i) => t.edits === report.edits[i]) ? report.results : null;

    // Tables on different connections can't share a transaction, so each saves on its own; a failure keeps its edits and the rest go on
    async function saveAll() {
        const out: Report['results'] = [];
        setReport(null);
        for (const [i, t] of tabs.entries()) {
            setSaving({ name: t.table, at: i + 1, of: tabs.length });
            const ok = await useQuery.getState().saveEdits(t.id);
            out.push({ name: t.table, saved: ok });
        }
        setSaving(null);
        const left = useQuery.getState().tables.filter((t) => editCount(t) > 0);
        setReport({ results: out, edits: left.map((t) => t.edits) });
    }

    return (
        <aside aria-label="Unsaved changes" className="flex h-full flex-col">
            <header className="flex h-10 flex-none items-center gap-2 pr-2 pl-3.5">
                <h2 className="font-semibold">Changes</h2>
                {total > 0 && (
                    <span className="truncate text-xs text-fg3">
                        {count(total, 'change')} in {count(tabs.length, 'table')}
                    </span>
                )}
                <button
                    type="button"
                    onClick={() => setChangesOpen(false)}
                    aria-label="Close changes panel"
                    title="Close"
                    className={cn(iconButton, 'ml-auto size-(--control)')}
                >
                    <CloseIcon className="size-4" aria-hidden />
                </button>
            </header>

            {total >= FILTER_AT && (
                <div className="flex-none px-3.5 pb-2">
                    <label className="field-box flex h-(--control) items-center gap-2 rounded-md px-2 text-xs">
                        <SearchIcon className="size-4 flex-none text-fg4" aria-hidden />
                        <input
                            type="search"
                            value={filter}
                            onChange={(e) => setFilter(e.target.value)}
                            onKeyDown={(e) => {
                                // Escape clears the filter first, before anything outside hears it
                                if (e.key !== 'Escape' || !filter) return;
                                e.stopPropagation();
                                setFilter('');
                            }}
                            placeholder="Filter by table, column or value…"
                            aria-label="Filter changes"
                            spellCheck={false}
                            autoComplete="off"
                            className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-fg4"
                        />
                    </label>
                </div>
            )}

            <div className="min-h-0 flex-1 overflow-auto">
                {pending.map((t) => (
                    <div key={targetKey(t)} className="pb-3">
                        <SchemaChanges target={t} primary={total === 0} />
                    </div>
                ))}
                {tabs.length === 0 ? (
                    pending.length > 0 ? null : (
                        <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-xs">
                            <p className="text-[14px] text-fg2">No unsaved changes</p>
                            <p className="max-w-60 text-pretty text-fg3">
                                Double-click a cell in a table to edit it, or paste and drag the fill handle over a range. Edits wait here until you
                                save them.
                            </p>
                            <p className="mt-2 flex items-center gap-1.5 text-fg4">
                                <Kbd>{saveShortcut}</Kbd> on a table tab opens this panel
                            </p>
                        </div>
                    )
                ) : sections.length === 0 ? (
                    <p className="px-4 py-8 text-center text-xs text-fg3">No changes match “{filter.trim()}”</p>
                ) : (
                    sections.map(({ tab, shown }) => (
                        <TableChanges key={tab.id} tab={tab} shown={shown} busy={saving !== null} filtering={filtering} />
                    ))
                )}
            </div>

            {(total > 0 || results) && (
                <footer className="flex flex-none flex-col gap-2 px-3.5 py-3">
                    <div aria-live="polite" className="empty:hidden">
                        {saving ? (
                            <p className="text-xs text-fg3">
                                Saving {saving.name}
                                {saving.of > 1 && `, ${saving.at} of ${saving.of}`}…
                            </p>
                        ) : (
                            results && (
                                <ul className="flex flex-col gap-1 text-xs">
                                    {results.map(({ name, saved }, i) => (
                                        <li key={i} className="flex items-start gap-1.5">
                                            {!saved ? (
                                                <ProblemIcon className="mt-0.5 size-3.5 flex-none text-danger" aria-hidden />
                                            ) : (
                                                <CheckIcon className="mt-0.5 size-3.5 flex-none text-success" aria-hidden />
                                            )}
                                            <span className="min-w-0 wrap-anywhere">
                                                <span className="text-fg2">{name}</span>{' '}
                                                <span className={saved ? 'text-fg3' : 'text-danger'}>{saved ? 'saved' : 'not saved'}</span>
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            )
                        )}
                    </div>
                    {total > 0 && (
                        <div className="flex flex-wrap items-center justify-end gap-2">
                            <p className="min-w-0 flex-1 basis-full text-xs text-fg3">Each table saves in its own transaction</p>
                            <DiscardButton
                                label="Discard all"
                                title={`Discard all ${count(total, 'change')}?`}
                                description={`The edits you haven’t saved to ${count(tabs.length, 'table')} are thrown away. The database isn’t touched.`}
                                disabled={saving !== null}
                                onConfirm={() => {
                                    const { discardEdits } = useQuery.getState();
                                    tabs.forEach((t) => discardEdits(t.id));
                                    setReport(null);
                                }}
                            />
                            <Button disabled={saving !== null} onClick={() => void saveAll()}>
                                {saving ? 'Saving…' : `Save all ${count(total, 'change')}`}
                            </Button>
                        </div>
                    )}
                </footer>
            )}
        </aside>
    );
}

import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { AddIcon, CloseIcon, OpenIcon } from '@/lib/icons';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/loading';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuShortcut,
    ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useConnections, type Connection } from '@/stores/connections';
import { isDirty, useQuery, type TableTab } from '@/stores/query';
import { useSchemaEdit } from '@/stores/schema-edit';
import { targetKey } from '@/lib/schema-graph';
import { tabIds } from '@/lib/tab-order';
import { useTabDrag } from '@/lib/use-tab-drag';
import { cn, newQueryShortcut, saveShortcut } from '@/lib/utils';

// The wrapper around the tab and its close button draws the fill, so the strip's sliding one is off
const sheetTab = 'h-full flex-none gap-1.5 text-[14px] font-normal not-disabled:data-inactive:hover:bg-transparent';

/** The one mark a tab may have after its name: a spinner while it runs, else an amber dot for unsaved work */
function Mark({ running, dirty }: { running: boolean; dirty: boolean }) {
    if (running) return <Spinner className="size-2.5" />;
    return dirty ? <span aria-hidden className="size-1.5 flex-none rounded-full bg-pencil" /> : null;
}

/** Renames a query tab in place: Enter or leaving saves, Escape cancels, blank keeps the old name */
function RenameInput({ id, title, onDone }: { id: string; title: string; onDone: () => void }) {
    const renameQuery = useQuery((s) => s.renameQuery);
    const [value, setValue] = useState(title);
    const commit = () => {
        renameQuery(id, value);
        onDone();
    };
    return (
        <input
            autoFocus
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => e.target.select()}
            onBlur={commit}
            onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
                else if (e.key === 'Escape') onDone();
            }}
            aria-label="Query tab name"
            spellCheck={false}
            className="h-6 w-36 rounded-sm border border-ring bg-transparent px-1.5 text-[14px] outline-none"
        />
    );
}

type TabProps = {
    id: string;
    label: string;
    /** The tooltip and the start of the accessible name; the label by default */
    title?: string;
    active: boolean;
    running: boolean;
    dirty: boolean;
    /** The tab's own menu items (Save, Rename… or Reload); the close items are shared */
    menu: ReactNode;
    /** Only a tab that can be renamed (has `onRename`) takes these */
    renaming?: boolean;
    onRename?: () => void;
    onRenamed?: () => void;
    onClose: (ids: string[]) => void;
    /** Starts a drag along the strip */
    onDrag: (e: PointerEvent<HTMLElement>, id: string) => void;
    /** Every tab id in strip order, for Close others / to the right and Move left / right, the keyboard's way to reorder */
    order: string[];
    /** Shown muted after the label, telling apart tabs with the same name (a table's schema) */
    qualifier?: string;
    kind: 'query' | 'table' | 'graph';
};

function SheetTab(props: TabProps) {
    const { id, label, title = label, active, running, dirty, menu, renaming, onRename, onRenamed, onClose, order, qualifier, kind, onDrag } = props;
    const index = order.indexOf(id);
    const state = running ? 'running' : dirty ? 'unsaved changes' : undefined;
    const name = [qualifier ? `${label} ${qualifier}` : label, `${kind} tab`, state].filter(Boolean).join(', ');
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <div
                    data-tab={id}
                    onPointerDown={(e) => onDrag(e, id)}
                    data-active-tab={active || undefined}
                    className={cn(
                        'group/tab relative flex h-(--control) flex-none scroll-mx-6 items-center rounded-md select-none',
                        active ? 'bg-fill pr-0.5' : 'hover:bg-fill focus-within:bg-fill',
                        // Above the tabs it passes, and solid so they don't show through
                        'data-dragging:z-10 data-dragging:bg-sheet data-dragging:bg-linear-to-r data-dragging:from-fill data-dragging:to-fill',
                    )}
                >
                    {renaming && onRenamed ? (
                        <span className="px-1" data-no-drag>
                            <RenameInput id={id} title={label} onDone={onRenamed} />
                        </span>
                    ) : (
                        <TabsTrigger
                            value={id}
                            className={cn(sheetTab, active && 'pr-1')}
                            title={[title, `${kind} tab`, state].filter(Boolean).join(' · ')}
                            aria-label={name}
                            // Middle-click closes, as in a browser
                            onAuxClick={(e) => e.button === 1 && onClose([id])}
                            onDoubleClick={onRename}
                        >
                            <span className="max-w-50 truncate">{label}</span>
                            {qualifier && <span className="max-w-32 truncate text-fg3">{qualifier}</span>}
                            <Mark running={running} dirty={dirty} />
                        </TabsTrigger>
                    )}
                    {/* The active tab keeps room for ×. On the others it lies over the end of the name, faded in the
                        hover colour, so no width changes and nothing moves */}
                    <span
                        className={cn(
                            'flex items-center group-data-dragging/tab:invisible',
                            !active &&
                                'pointer-events-none absolute inset-y-0 right-0 rounded-r-md bg-sheet bg-linear-to-r from-fill to-fill pr-0.5 pl-4 opacity-0 [mask-image:linear-gradient(to_right,transparent,black_1rem)] group-focus-within/tab:opacity-100 group-hover/tab:opacity-100',
                        )}
                    >
                        <button
                            type="button"
                            data-no-drag
                            onClick={() => onClose([id])}
                            aria-label={dirty ? `Close ${label} (unsaved changes)` : `Close ${label}`}
                            title="Close"
                            className={cn(
                                'grid size-6 place-items-center rounded-sm text-fg3 outline-none hover:bg-fill-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70',
                                !active && 'group-focus-within/tab:pointer-events-auto group-hover/tab:pointer-events-auto',
                            )}
                        >
                            <CloseIcon className="size-4" aria-hidden />
                        </button>
                    </span>
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
                {menu}
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={() => onClose([id])}>Close</ContextMenuItem>
                <ContextMenuItem disabled={index <= 0} onSelect={() => useQuery.getState().moveTab(id, order[index - 1])}>
                    Move left
                </ContextMenuItem>
                <ContextMenuItem disabled={index === order.length - 1} onSelect={() => useQuery.getState().moveTab(id, order[index + 1])}>
                    Move right
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem disabled={order.length < 2} onSelect={() => onClose(order.filter((t) => t !== id))}>
                    Close others
                </ContextMenuItem>
                <ContextMenuItem disabled={index === order.length - 1} onSelect={() => onClose(order.slice(index + 1))}>
                    Close to the right
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onClose(order)}>Close all</ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}

/**
 * What tells apart table tabs with the same table name: the schema when theirs differ, else the
 * database, else the connection. Tabs with a unique name get none. O(tabs)
 */
function tableQualifiers(tables: TableTab[], connections: Connection[]) {
    const byName = new Map<string, TableTab[]>();
    for (const t of tables) {
        const name = t.table.toLowerCase();
        const same = byName.get(name);
        if (same) same.push(t);
        else byName.set(name, [t]);
    }
    const qualifiers = new Map<string, string>();
    for (const same of byName.values()) {
        if (same.length < 2) continue;
        const differ = (part: (t: TableTab) => string) => new Set(same.map(part)).size === same.length;
        const bySchema = differ((t) => t.schema);
        const byDatabase = !bySchema && differ((t) => t.database);
        for (const t of same) {
            let qualifier: string;
            if (bySchema) qualifier = t.schema;
            else if (byDatabase) qualifier = `${t.database}.${t.schema}`;
            else qualifier = connections.find((c) => c.id === t.connectionId)?.label ?? 'closed';
            qualifiers.set(t.id, qualifier);
        }
    }
    return qualifiers;
}

const graphLabel = (g: { table?: string | null; schema: string }) => `${g.table || g.schema} graph`;

/** Which ends of the tab strip have more beyond them, and the active tab kept in view */
function useStrip(activeTab: string, widths: string) {
    const ref = useRef<HTMLDivElement>(null);
    const [more, setMore] = useState({ left: false, right: false });
    const measure = () => {
        const el = ref.current;
        if (!el) return;
        const left = el.scrollLeft > 0;
        // Half a pixel of slack: scroll positions are fractional at some zoom levels
        const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 0.5;
        setMore((was) => (was.left === left && was.right === right ? was : { left, right }));
    };
    /** The margin on each tab keeps it clear of the faded edge */
    const reveal = () => ref.current?.querySelector('[data-active-tab]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // Not after every render: typing in the editor renders the tabs too, and measuring forces a layout
    useLayoutEffect(measure, [activeTab, widths]);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        // Also when the list button appears and takes room from the strip
        const resized = new ResizeObserver(() => {
            reveal();
            measure();
        });
        resized.observe(el);
        return () => resized.disconnect();
    }, []);
    useLayoutEffect(() => void reveal(), [activeTab]);
    const mask = `linear-gradient(to right, transparent, black ${more.left ? 24 : 0}px, black calc(100% - ${more.right ? 24 : 0}px), transparent)`;
    return { ref, onScroll: measure, overflowing: more.left || more.right, style: { maskImage: mask } };
}

type Listed = Pick<TabProps, 'id' | 'label' | 'qualifier' | 'title' | 'kind' | 'running' | 'dirty' | 'menu'>;

/** Every open tab as a list, for when the strip can't show them all */
function AllTabs({ tabs, activeTab }: { tabs: Listed[]; activeTab: string }) {
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button variant="ghost" size="icon" className="ml-auto" aria-label="All open tabs" title="All open tabs">
                    <OpenIcon aria-hidden />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" aria-label="Open tabs" className="max-h-[min(22rem,60vh)] w-72 overflow-y-auto p-1">
                <ul>
                    {tabs.map((t) => (
                        <li key={t.id}>
                            <button
                                type="button"
                                aria-current={t.id === activeTab || undefined}
                                onClick={() => {
                                    useQuery.getState().setActiveTab(t.id);
                                    setOpen(false);
                                }}
                                className={cn(
                                    'flex h-(--control) w-full items-center gap-1.5 rounded-md px-2.5 text-left text-[14px] outline-none hover:bg-fill focus-visible:bg-fill focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset',
                                    t.id === activeTab && 'font-semibold',
                                )}
                            >
                                <span className="truncate">{t.label}</span>
                                {t.qualifier && <span className="truncate text-fg3">{t.qualifier}</span>}
                                <Mark running={t.running} dirty={t.dirty} />
                                {t.dirty && !t.running && <span className="sr-only">, unsaved changes</span>}
                                <span className="ml-auto flex-none pl-2 text-xs font-normal text-fg3">{t.kind}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            </PopoverContent>
        </Popover>
    );
}

/** The open queries, tables and graphs, in the order the person left them, then + for a new query */
export function SheetTabs() {
    const queries = useQuery((s) => s.queries);
    const tables = useQuery((s) => s.tables);
    const graphs = useQuery((s) => s.graphs);
    const staged = useSchemaEdit((s) => s.changes);
    const activeTab = useQuery((s) => s.activeTab);
    const { setActiveTab, newQuery, save, duplicateQuery, queryTable, requestClose, finishClose } = useQuery.getState();
    const closing = useQuery((s) => s.closing);
    const connections = useConnections((s) => s.connections);
    const [renaming, setRenaming] = useState<string | null>(null);
    const tabOrder = useQuery((s) => s.tabOrder);

    const order = tabIds({ queries, tables, graphs, tabOrder });
    const qualifiers = tableQualifiers(tables, connections);
    const on = (t: { connectionId: string }) => connections.find((c) => c.id === t.connectionId)?.label ?? 'a closed connection';
    const listed: Listed[] = [
        ...queries.map((q) => ({
            id: q.id,
            label: q.title,
            kind: 'query' as const,
            running: q.runningSince !== null,
            dirty: isDirty(q),
            menu: (
                <>
                    <ContextMenuItem disabled={!isDirty(q)} onSelect={() => save(q.id)}>
                        Save
                        <ContextMenuShortcut>{saveShortcut}</ContextMenuShortcut>
                    </ContextMenuItem>
                    {/* After the menu closes, so it doesn't take focus back from the input */}
                    <ContextMenuItem onSelect={() => setTimeout(() => setRenaming(q.id))}>Rename</ContextMenuItem>
                    <ContextMenuItem onSelect={() => duplicateQuery(q.id)}>Duplicate</ContextMenuItem>
                </>
            ),
        })),
        ...tables.map((t) => ({
            id: t.id,
            label: t.table,
            qualifier: qualifiers.get(t.id),
            title: `${t.database}.${t.schema}.${t.table} on ${on(t)}`,
            kind: 'table' as const,
            running: t.runningSince !== null,
            dirty: isDirty(t),
            menu: (
                <ContextMenuItem disabled={t.runningSince !== null} onSelect={() => void queryTable(t.id, {})}>
                    Reload
                </ContextMenuItem>
            ),
        })),
        ...graphs.map((g) => ({
            id: g.id,
            label: graphLabel(g),
            title: `${g.database}.${g.schema}${g.table ? `.${g.table}` : ''} on ${on(g)}`,
            kind: 'graph' as const,
            running: false,
            // Dotted while its schema has edits waiting to be applied
            dirty: (staged[targetKey(g)]?.length ?? 0) > 0,
            menu: null,
        })),
    ].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    const { overflowing, ...strip } = useStrip(
        activeTab,
        listed.map((t) => `${t.id} ${t.label} ${t.qualifier} ${t.running} ${t.dirty} ${renaming === t.id}`).join('|'),
    );
    const onDrag = useTabDrag(strip.ref);
    // Query tabs with unsaved SQL and table tabs with unsaved edits, by name
    const dirtyClosing = [...queries, ...tables].filter((t) => closing.includes(t.id) && isDirty(t)).map((t) => ('title' in t ? t.title : t.table));

    return (
        <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-none">
            <div className="flex h-10 items-center px-2">
                <TabsList
                    {...strip}
                    className="h-full min-w-0 justify-start overflow-x-auto overflow-y-hidden scrollbar-none p-0 [&>span[aria-hidden]]:hidden"
                >
                    {listed.map((t) => (
                        <SheetTab
                            key={t.id}
                            {...t}
                            active={t.id === activeTab}
                            renaming={renaming === t.id}
                            onRename={t.kind === 'query' ? () => setRenaming(t.id) : undefined}
                            onRenamed={() => setRenaming(null)}
                            onClose={requestClose}
                            order={order}
                            onDrag={onDrag}
                        />
                    ))}
                </TabsList>
                {/* Right after the last tab, where the next one will appear */}
                <button
                    onClick={newQuery}
                    aria-label="New query"
                    title={`New query (${newQueryShortcut})`}
                    className="ml-0.5 grid size-(--control) flex-none place-items-center rounded-md text-fg3 hover:bg-hover hover:text-foreground"
                >
                    <AddIcon className="size-4" aria-hidden />
                </button>
                {overflowing && <AllTabs tabs={listed} activeTab={activeTab} />}
            </div>

            <AlertDialog open={dirtyClosing.length > 0} onOpenChange={(open) => !open && finishClose(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {dirtyClosing.length === 1 ? `Save changes to ${dirtyClosing[0]}?` : `Save changes to ${dirtyClosing.length} tabs?`}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {dirtyClosing.length === 1
                                ? 'Its unsaved changes are lost if you close it without saving.'
                                : `${dirtyClosing.join(', ')} have unsaved changes, lost if you close them without saving.`}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <Button variant="ghost" onClick={() => finishClose(false)}>
                            Don’t save
                        </Button>
                        <AlertDialogAction onClick={() => finishClose(true)}>Save</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </Tabs>
    );
}

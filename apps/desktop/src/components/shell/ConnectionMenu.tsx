import { useRef, useState } from 'react';
import { OpenIcon } from '@/lib/icons';
import type { SavedConfig, SavedConnection } from '@/bindings';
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
import {
    ContextMenuDestructiveItem,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
} from '@/components/ui/context-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { closedState, errorMessage, useConnections, type ConnectionState } from '@/stores/connections';
import { useLocal } from '@/stores/local';
import { showConnection, useShown } from '@/stores/shown';
import { useInWorkspace, useUi } from '@/stores/ui';
import { supports } from '@/lib/database-ddl';
import { serverName } from '@/lib/connection-string';
import { engineName } from '@/lib/engines';
import { useCopy } from '@/lib/use-copy';
import { ConnectDialog } from './ConnectDialog';
import { newQueryOn, openDatabaseAction, type Leave } from './ContainerMenu';
import { EngineLogo } from './engine-logos';
import { filterAt, footButton, MoreButton, pickerList, pickerRow, pickerTrigger, PickerFilter, usePickerLeave } from './picker';
import { StatusDot } from './StatusDot';
import { later, RowMenu } from './tree';

const stateText: Record<ConnectionState, string> = {
    open: 'Connected',
    connecting: 'Connecting…',
    failed: 'Couldn’t connect',
    closed: 'Not connected',
};

/** user@host:port/database (SQL Server: host\\instance), or a SQLite file’s path: never the password */
function connectionDetails(config: SavedConfig) {
    if (config.kind === 'sqlite') return config.path;
    const { user, host, port, database } = config;
    // The Azure CLI and managed identity sign in without a user name
    const server = serverName(host, config.kind === 'mssql' ? (config.instance ?? '') : '');
    return `${user ? `${user}@` : ''}${server}:${port}${database ? `/${database}` : ''}`;
}

/** The connection’s name as an input: Enter or leaving it saves, Escape cancels; blank keeps the old name */
function RenameInput({ saved, onDone }: { saved: SavedConnection; onDone: () => void }) {
    const rename = useConnections((s) => s.rename);
    const [error, setError] = useState('');
    const finished = useRef(false);

    async function save(value: string) {
        if (finished.current) return;
        finished.current = true;
        const label = value.trim();
        if (label && label !== saved.label) {
            try {
                await rename(saved.id, label);
            } catch (err) {
                finished.current = false;
                setError(errorMessage(err));
                return;
            }
        }
        onDone();
    }

    return (
        <div className="px-1 py-1.5">
            <input
                autoFocus
                autoComplete="off"
                defaultValue={saved.label}
                aria-label="Connection name"
                data-rename
                aria-invalid={!!error || undefined}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => void save(e.currentTarget.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') void save(e.currentTarget.value);
                    if (e.key === 'Escape') {
                        finished.current = true;
                        onDone();
                    }
                }}
                className="h-7 w-full rounded-sm bg-background px-1.5 ring-1 ring-ring outline-none aria-invalid:ring-danger"
            />
            {error && (
                <p role="alert" className="pt-1 text-xs text-danger">
                    {error}
                </p>
            )}
        </div>
    );
}

/** The other workspaces, to move a connection to; nothing when there's only one */
function MoveToWorkspace({ savedId }: { savedId: string }) {
    const workspaces = useUi((s) => s.workspaces);
    const current = useUi((s) => s.workspace);
    const others = workspaces.filter((w) => w.id !== current);
    if (!others.length) return null;
    return (
        <ContextMenuSub>
            <ContextMenuSubTrigger>Move to workspace</ContextMenuSubTrigger>
            <ContextMenuSubContent>
                {others.map((w) => (
                    <ContextMenuItem key={w.id} onSelect={() => useUi.getState().moveConnection(savedId, w.id)}>
                        {w.name}
                    </ContextMenuItem>
                ))}
            </ContextMenuSubContent>
        </ContextMenuSub>
    );
}

type Ask = { type: 'new' } | { type: 'edit' | 'remove'; saved: SavedConnection };

/** One saved connection: picking it shows it (connecting it if needed); right-click or "more" for the rest */
function ConnectionRow({ saved, shown, leave, onAsk }: { saved: SavedConnection; shown: boolean; leave: Leave; onAsk: (ask: Ask) => void }) {
    const c = useConnections((s) => s.connections.find((c) => c.savedId === saved.id));
    const closed = useConnections((s) => s.closed[saved.id]);
    const [, copy] = useCopy();
    const [renaming, setRenaming] = useState(false);
    const state: ConnectionState = c ? 'open' : closedState(closed);
    const error = !c && typeof closed === 'object' ? closed.error : undefined;
    const { open, disconnect, refresh } = useConnections.getState();

    if (renaming)
        return (
            <li>
                <RenameInput saved={saved} onDone={() => setRenaming(false)} />
            </li>
        );

    const menu = (
        <>
            {c ? (
                <>
                    <ContextMenuItem
                        onSelect={() => {
                            newQueryOn(c.id);
                            leave(() => {});
                        }}
                    >
                        New query
                    </ContextMenuItem>
                    {supports(c.kind, 'createDatabase') && (
                        <ContextMenuItem onSelect={later(() => leave(() => openDatabaseAction(c, 'createDatabase')))}>New database…</ContextMenuItem>
                    )}
                    {/* Limited to one database, it has no database row to put this on */}
                    {supports(c.kind, 'createSchema') && !c.switchable && (
                        <ContextMenuItem onSelect={later(() => leave(() => openDatabaseAction(c, 'createSchema', '', c.database)))}>
                            New schema…
                        </ContextMenuItem>
                    )}
                    <ContextMenuItem onSelect={() => void refresh(c.id).catch(() => {})}>Refresh</ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => void disconnect(c.id).then(() => open(saved.id))}>Reconnect</ContextMenuItem>
                    <ContextMenuItem onSelect={() => void disconnect(c.id)}>Disconnect</ContextMenuItem>
                </>
            ) : (
                <ContextMenuItem disabled={state === 'connecting'} onSelect={() => void open(saved.id)}>
                    Connect
                </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={later(() => leave(() => onAsk({ type: 'edit', saved })))}>Edit connection…</ContextMenuItem>
            <ContextMenuItem
                onSelect={later((e) => {
                    e.preventDefault();
                    setRenaming(true);
                })}
            >
                Rename
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => copy(connectionDetails(saved.config))}>Copy connection details</ContextMenuItem>
            <MoveToWorkspace savedId={saved.id} />
            <ContextMenuSeparator />
            <ContextMenuDestructiveItem onSelect={later(() => leave(() => onAsk({ type: 'remove', saved })))}>Remove…</ContextMenuDestructiveItem>
        </>
    );

    return (
        <li>
            <RowMenu menu={menu}>
                <div className={pickerRow}>
                    <button
                        type="button"
                        data-row
                        aria-current={shown || undefined}
                        onClick={() => {
                            showConnection(saved.id);
                            leave(() => {});
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-md px-2 py-1 text-left"
                    >
                        <EngineLogo id={saved.config.kind} className="size-4 flex-none" />
                        <span className="min-w-0 flex-1">
                            <span className="block truncate" title={saved.label}>
                                {saved.label}
                            </span>
                            <span className="flex items-center gap-1.5 text-xs text-fg3">
                                <StatusDot state={state} />
                                <span className="truncate">
                                    {engineName[saved.config.kind]} · {stateText[state]}
                                </span>
                            </span>
                        </span>
                    </button>
                    <MoreButton label={`Actions for ${saved.label}`} title="Connection actions" />
                </div>
            </RowMenu>
            {error && (
                <p role="alert" className="line-clamp-2 px-2 pb-1 pl-8 text-xs text-danger" title={error}>
                    {error}
                </p>
            )}
        </li>
    );
}

/** The top bar's connection button: the shown connection, and the workspace's others to switch to */
export function ConnectionMenu() {
    const inWorkspace = useInWorkspace();
    const saved = useConnections((s) => s.saved).filter((s) => inWorkspace(s.id));
    const { saved: current, c } = useShown();
    const closed = useConnections((s) => (current ? s.closed[current.id] : undefined));
    const state: ConnectionState = c ? 'open' : closedState(closed);
    const [open, setOpen] = useState(false);
    const [filter, setFilter] = useState('');
    const [ask, setAsk] = useState<Ask | null>(null);
    const { trigger, leave, onCloseAutoFocus } = usePickerLeave(setOpen);
    const setCreateOpen = useLocal((s) => s.setCreateOpen);
    const q = filter.trim().toLowerCase();
    const listed = saved.length > filterAt && q ? saved.filter((s) => s.label.toLowerCase().includes(q)) : saved;
    const back = () => trigger.current?.focus();
    // There is no trigger inside these dialogs for Radix to return focus to
    const closeAsk = () => {
        setAsk(null);
        requestAnimationFrame(back);
    };
    const label = current?.label ?? 'No connection';

    return (
        <>
            <Popover
                open={open}
                onOpenChange={(o) => {
                    setOpen(o);
                    setFilter('');
                }}
            >
                <PopoverTrigger asChild>
                    <button
                        ref={trigger}
                        type="button"
                        aria-label={current ? `Connection: ${label}, ${stateText[state]}` : 'Connection: none'}
                        title={current ? `${label} · ${stateText[state]}` : 'Connections'}
                        className={pickerTrigger}
                    >
                        <StatusDot state={state} />
                        <span className="truncate">{label}</span>
                        <OpenIcon className="size-4 flex-none text-fg4" aria-hidden />
                    </button>
                </PopoverTrigger>
                <PopoverContent
                    className="w-72 p-1"
                    aria-label="Connections"
                    onCloseAutoFocus={onCloseAutoFocus}
                    // Escape in a rename field ends the rename, not the popover
                    onEscapeKeyDown={(e) => (e.target as HTMLElement).matches('[data-rename]') && e.preventDefault()}
                >
                    {saved.length > filterAt && <PickerFilter value={filter} onChange={setFilter} label="Filter connections" />}
                    <ul className={pickerList} aria-label="Saved connections">
                        {listed.map((s) => (
                            <ConnectionRow key={s.id} saved={s} shown={s.id === current?.id} leave={leave} onAsk={setAsk} />
                        ))}
                        {!listed.length && <li className="px-2 py-3 text-fg3">{saved.length ? 'No connection matches' : 'No saved connections'}</li>}
                    </ul>
                    <div className="mt-1 border-t border-border-soft pt-1">
                        <button type="button" onClick={() => leave(() => setAsk({ type: 'new' }))} className={footButton}>
                            New connection…
                        </button>
                        <button type="button" onClick={() => leave(() => setCreateOpen(true))} className={footButton}>
                            Create local database…
                        </button>
                    </div>
                </PopoverContent>
            </Popover>
            <ConnectDialog open={ask?.type === 'new'} onOpenChange={(o) => !o && closeAsk()} />
            {ask?.type === 'edit' && <ConnectDialog edit={ask.saved} open onOpenChange={(o) => !o && closeAsk()} />}
            <AlertDialog open={ask?.type === 'remove'} onOpenChange={(o) => !o && setAsk(null)}>
                {ask?.type === 'remove' && (
                    <AlertDialogContent
                        onCloseAutoFocus={(e) => {
                            e.preventDefault();
                            back();
                        }}
                    >
                        <AlertDialogHeader>
                            <AlertDialogTitle>Remove {ask.saved.label}?</AlertDialogTitle>
                            <AlertDialogDescription>
                                QluePrint forgets this connection and deletes its saved password. The database itself isn’t touched.
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction variant="destructive-solid" onClick={() => void useConnections.getState().forget(ask.saved.id)}>
                                Remove connection
                            </AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                )}
            </AlertDialog>
        </>
    );
}

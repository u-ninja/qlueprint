import { useMemo, useState } from 'react';
import { Clipboard, Ellipsis, FileCode2, Filter, Info, Play, Trash2 } from 'lucide-react';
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
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { filterHistory, useHistory, type HistoryFilter, type HistoryStatus, type QueryHistoryEntry } from '@/stores/history';
import { errorMessage, useConnections } from '@/stores/connections';
import { useQuery } from '@/stores/query';
import { inShownWorkspace, useUi, workspaceOf } from '@/stores/ui';

type Filters = {
    connectionId: string;
    status: HistoryStatus | 'all';
    from: string;
    to: string;
    minDuration: string;
    maxDuration: string;
};

const initialFilters: Filters = {
    connectionId: 'all',
    status: 'all',
    from: '',
    to: '',
    minDuration: '',
    maxDuration: '',
};

function dateBound(value: string, endOfDay = false) {
    if (!value) return null;
    const time = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00'}`).getTime();
    return Number.isFinite(time) ? time : null;
}

function numberBound(value: string) {
    if (!value.trim()) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
}

function queryFilter(text: string, filters: Filters): HistoryFilter {
    return {
        text,
        connectionId: filters.connectionId === 'all' ? undefined : filters.connectionId,
        status: filters.status,
        from: dateBound(filters.from),
        to: dateBound(filters.to, true),
        minDurationMs: numberBound(filters.minDuration),
        maxDurationMs: numberBound(filters.maxDuration),
    };
}

function formatTime(timestamp: string) {
    return new Date(timestamp).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function formatDuration(durationMs: number) {
    return `${durationMs.toLocaleString()} ms`;
}

function entrySummary(entry: QueryHistoryEntry) {
    const result =
        entry.rows !== null
            ? `${entry.rows.toLocaleString()} rows`
            : entry.rowsAffected !== null
              ? `${entry.rowsAffected.toLocaleString()} affected`
              : null;
    return [entry.connectionLabel, formatTime(entry.timestamp), formatDuration(entry.durationMs), result].filter(Boolean).join(' · ');
}

function activeFilterCount(filters: Filters) {
    return [
        filters.connectionId !== 'all',
        filters.status !== 'all',
        filters.from !== '',
        filters.to !== '',
        filters.minDuration !== '',
        filters.maxDuration !== '',
    ].filter(Boolean).length;
}

function HistoryDetails({ entry, onClose }: { entry: QueryHistoryEntry | null; onClose: () => void }) {
    return (
        <Dialog open={entry !== null} onOpenChange={(open) => !open && onClose()}>
            {entry && (
                <DialogContent className="sm:max-w-xl">
                    <DialogHeader>
                        <DialogTitle>Query execution</DialogTitle>
                        <DialogDescription>
                            {entry.status === 'success' ? 'Succeeded' : 'Failed'} · {entry.connectionLabel} · {formatTime(entry.timestamp)}
                        </DialogDescription>
                    </DialogHeader>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
                        <dt className="text-fg3">Database</dt>
                        <dd className="min-w-0 truncate">{entry.database ?? 'Connection default'}</dd>
                        <dt className="text-fg3">Duration</dt>
                        <dd className="tabular-nums">{formatDuration(entry.durationMs)}</dd>
                        {entry.rows !== null && (
                            <>
                                <dt className="text-fg3">Rows</dt>
                                <dd className="tabular-nums">{entry.rows.toLocaleString()}</dd>
                            </>
                        )}
                        {entry.rowsAffected !== null && (
                            <>
                                <dt className="text-fg3">Rows affected</dt>
                                <dd className="tabular-nums">{entry.rowsAffected.toLocaleString()}</dd>
                            </>
                        )}
                    </dl>
                    {entry.status === 'failure' && (
                        <p role="alert" className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger select-text">
                            {entry.failureMessage}
                        </p>
                    )}
                    <pre className="max-h-64 overflow-auto rounded-md surface-recessed px-3 py-2 font-mono text-xs whitespace-pre-wrap select-text">
                        {entry.sql}
                    </pre>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                                useQuery.getState().openQuery({
                                    sql: entry.sql,
                                    connectionId: entry.connectionId,
                                    database: entry.database,
                                });
                                onClose();
                            }}
                        >
                            <FileCode2 aria-hidden /> Open in new tab
                        </Button>
                    </DialogFooter>
                </DialogContent>
            )}
        </Dialog>
    );
}

function HistoryRow({
    entry,
    onDetails,
    onRerun,
    onCopy,
}: {
    entry: QueryHistoryEntry;
    onDetails: () => void;
    onRerun: () => void;
    onCopy: () => void;
}) {
    const open = () =>
        useQuery.getState().openQuery({
            sql: entry.sql,
            connectionId: entry.connectionId,
            database: entry.database,
        });

    return (
        <li className="flex items-start gap-1 border-b border-border-soft py-2 last:border-b-0">
            <button
                type="button"
                className="min-w-0 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                onClick={open}
            >
                <span className="flex min-w-0 items-center gap-1.5">
                    <span aria-hidden className={`size-1.5 flex-none rounded-full ${entry.status === 'success' ? 'bg-success' : 'bg-danger'}`} />
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg2" title={entry.sql}>
                        {entry.sql.replace(/\s+/g, ' ')}
                    </span>
                </span>
                <span className="mt-1 block truncate pl-3 text-[10px] text-fg3" title={entrySummary(entry)}>
                    {entry.status === 'success' ? 'Succeeded' : 'Failed'} · {entrySummary(entry)}
                </span>
            </button>
            <Popover>
                <PopoverTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Actions for query from ${entry.connectionLabel} at ${formatTime(entry.timestamp)}`}
                        title="Query actions"
                    >
                        <Ellipsis aria-hidden />
                    </Button>
                </PopoverTrigger>
                <PopoverContent side="right" className="flex w-48 flex-col gap-1 p-1.5">
                    <Button variant="ghost" size="sm" className="justify-start" onClick={open}>
                        <FileCode2 aria-hidden /> Open in new tab
                    </Button>
                    <Button variant="ghost" size="sm" className="justify-start" onClick={onRerun}>
                        <Play aria-hidden /> Run again
                    </Button>
                    <Button variant="ghost" size="sm" className="justify-start" onClick={onCopy}>
                        <Clipboard aria-hidden /> Copy SQL
                    </Button>
                    <Button variant="ghost" size="sm" className="justify-start" onClick={onDetails}>
                        <Info aria-hidden /> Execution details
                    </Button>
                </PopoverContent>
            </Popover>
        </li>
    );
}

export function HistorySidebar() {
    const allEntries = useHistory((s) => s.entries);
    const clearHistory = useHistory((s) => s.clearHistory);
    const saved = useConnections((s) => s.saved);
    const workspaceId = useUi((s) => s.workspace);
    const placement = useUi((s) => s.placement);
    const entries = useMemo(() => allEntries.filter((entry) => entry.workspaceId === workspaceId), [allEntries, workspaceId]);
    const savedConnections = useMemo(
        () => saved.filter((connection) => workspaceOf(placement, connection.id) === workspaceId),
        [saved, placement, workspaceId],
    );
    const [text, setText] = useState('');
    const [filters, setFilters] = useState(initialFilters);
    const [selected, setSelected] = useState<QueryHistoryEntry | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [feedback, setFeedback] = useState<string | null>(null);

    const connectionOptions = useMemo(() => {
        const options = new Map(savedConnections.map((connection) => [connection.id, connection.label]));
        for (const entry of entries) {
            if (!options.has(entry.connectionId)) options.set(entry.connectionId, entry.connectionLabel);
        }
        return [...options].map(([value, label]) => ({ value, label }));
    }, [entries, savedConnections]);
    const visible = useMemo(() => filterHistory(entries, queryFilter(text, filters)), [entries, text, filters]);
    const filterCount = activeFilterCount(filters);

    async function copy(entry: QueryHistoryEntry) {
        setActionError(null);
        setFeedback(null);
        try {
            await navigator.clipboard.writeText(entry.sql);
            setFeedback('SQL copied to the clipboard.');
        } catch (error) {
            setActionError(`Couldn’t copy SQL: ${errorMessage(error)}`);
        }
    }

    async function rerun(entry: QueryHistoryEntry) {
        setActionError(null);
        setFeedback(null);
        const revision = useQuery.getState().workspaceRevision;
        if (!inShownWorkspace(entry.connectionId)) {
            setActionError('Switch to the workspace containing this connection to rerun the query.');
            return;
        }
        const saved = useConnections.getState().saved.find((connection) => connection.id === entry.connectionId);
        if (!saved) {
            setActionError(`Couldn’t rerun this query: the saved connection “${entry.connectionLabel}” no longer exists.`);
            return;
        }
        try {
            if (!useConnections.getState().connections.some((connection) => connection.id === saved.id)) {
                await useConnections.getState().open(saved.id);
            }
            if (useQuery.getState().workspaceRevision !== revision || !inShownWorkspace(entry.connectionId)) return;
            const opened = useConnections.getState().connections.some((connection) => connection.id === saved.id);
            if (!opened) {
                const state = useConnections.getState().closed[saved.id];
                throw new Error(typeof state === 'object' ? state.error : `Couldn’t connect to “${saved.label}”.`);
            }
            useQuery.getState().openQuery({ sql: entry.sql, connectionId: entry.connectionId, database: entry.database });
            await useQuery.getState().run(entry.sql);
        } catch (error) {
            setActionError(`Couldn’t rerun query: ${errorMessage(error)}`);
        }
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-2 px-2.5 pb-2">
            <div className="flex items-center gap-1.5">
                <Input
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    aria-label="Search query history"
                    placeholder="Search history"
                    className="h-7 text-xs"
                />
                <Popover>
                    <PopoverTrigger asChild>
                        <Button
                            variant="outline"
                            size="sm"
                            aria-label={`History filters${filterCount ? `, ${filterCount} active` : ''}`}
                            title={`History filters${filterCount ? ` · ${filterCount} active` : ''}`}
                        >
                            <Filter aria-hidden />
                            {filterCount > 0 && <span className="text-[11px] tabular-nums">{filterCount}</span>}
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent side="right" className="grid w-64 gap-3">
                        <div className="grid gap-1.5">
                            <label htmlFor="history-connection" className="text-xs text-fg3">
                                Connection
                            </label>
                            <Select value={filters.connectionId} onValueChange={(connectionId) => setFilters((s) => ({ ...s, connectionId }))}>
                                <SelectTrigger id="history-connection" size="sm">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent position="popper">
                                    <SelectItem value="all">All connections</SelectItem>
                                    {connectionOptions.map((connection) => (
                                        <SelectItem key={connection.value} value={connection.value}>
                                            {connection.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="grid gap-1.5">
                            <label htmlFor="history-status" className="text-xs text-fg3">
                                Status
                            </label>
                            <Select
                                value={filters.status}
                                onValueChange={(status) =>
                                    setFilters((s) => ({
                                        ...s,
                                        status: status === 'success' || status === 'failure' ? status : 'all',
                                    }))
                                }
                            >
                                <SelectTrigger id="history-status" size="sm">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent position="popper">
                                    <SelectItem value="all">All statuses</SelectItem>
                                    <SelectItem value="success">Succeeded</SelectItem>
                                    <SelectItem value="failure">Failed</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <label className="grid gap-1.5 text-xs text-fg3">
                                From
                                <Input
                                    type="date"
                                    value={filters.from}
                                    onChange={(event) => setFilters((s) => ({ ...s, from: event.target.value }))}
                                />
                            </label>
                            <label className="grid gap-1.5 text-xs text-fg3">
                                To
                                <Input type="date" value={filters.to} onChange={(event) => setFilters((s) => ({ ...s, to: event.target.value }))} />
                            </label>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <label className="grid gap-1.5 text-xs text-fg3">
                                Min duration (ms)
                                <Input
                                    type="number"
                                    min={0}
                                    value={filters.minDuration}
                                    onChange={(event) => setFilters((s) => ({ ...s, minDuration: event.target.value }))}
                                />
                            </label>
                            <label className="grid gap-1.5 text-xs text-fg3">
                                Max duration (ms)
                                <Input
                                    type="number"
                                    min={0}
                                    value={filters.maxDuration}
                                    onChange={(event) => setFilters((s) => ({ ...s, maxDuration: event.target.value }))}
                                />
                            </label>
                        </div>
                        <Button variant="outline" size="sm" onClick={() => setFilters(initialFilters)}>
                            Clear filters
                        </Button>
                    </PopoverContent>
                </Popover>
                <AlertDialog>
                    <AlertDialogTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Clear query history"
                            title="Clear query history"
                            disabled={entries.length === 0}
                        >
                            <Trash2 aria-hidden />
                        </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>Clear query history?</AlertDialogTitle>
                            <AlertDialogDescription>
                                This removes this workspace’s locally stored history. It doesn’t delete query tabs or change anything in your databases.
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction
                                variant="destructive"
                                onClick={() => {
                                    clearHistory(workspaceId);
                                    setSelected(null);
                                    setFeedback(null);
                                    setActionError(null);
                                }}
                            >
                                Clear history
                            </AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            </div>
            {actionError && (
                <p role="alert" className="px-1 text-[11px] text-danger">
                    {actionError}
                </p>
            )}
            {feedback && (
                <p role="status" className="px-1 text-[11px] text-success">
                    {feedback}
                </p>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto">
                {visible.length ? (
                    <ul>
                        {visible.map((entry) => (
                            <HistoryRow
                                key={entry.id}
                                entry={entry}
                                onDetails={() => setSelected(entry)}
                                onRerun={() => void rerun(entry)}
                                onCopy={() => void copy(entry)}
                            />
                        ))}
                    </ul>
                ) : (
                    <p className="px-2 py-8 text-center text-xs text-fg3">
                        {entries.length === 0 ? 'Run a query to see it here.' : 'No history matches these filters.'}
                    </p>
                )}
            </div>
            <HistoryDetails entry={selected} onClose={() => setSelected(null)} />
        </div>
    );
}

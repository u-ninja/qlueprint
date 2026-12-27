import { useMemo, useRef, useState } from 'react';
import { DeleteIcon, FilterIcon, MoreIcon } from '@/lib/icons';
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
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Group, GroupRow } from '@/components/ui/group';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useFieldChecks } from '@/lib/use-field-checks';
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

// Made once: a row needs several, and a full history has a thousand rows
const full = new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' });
const clock = new Intl.DateTimeFormat([], { timeStyle: 'short' });
const dayMonth = new Intl.DateTimeFormat([], { day: 'numeric', month: 'short' });
const dayMonthYear = new Intl.DateTimeFormat([], { day: 'numeric', month: 'short', year: 'numeric' });

const formatTime = (timestamp: string) => full.format(new Date(timestamp));

/** The time today, else the day; the year only when it isn't this one */
function shortTime(timestamp: string) {
    const date = new Date(timestamp);
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return clock.format(date);
    return (date.getFullYear() === now.getFullYear() ? dayMonth : dayMonthYear).format(date);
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

function HistoryDetails({
    entry,
    onClose,
    returnTo,
}: {
    entry: QueryHistoryEntry | null;
    onClose: () => void;
    /** The row's actions button: the menu item that opened this is gone by then */
    returnTo: () => HTMLElement | null;
}) {
    return (
        <Dialog open={entry !== null} onOpenChange={(open) => !open && onClose()}>
            {entry && (
                <DialogContent
                    className="flex max-h-[calc(100%-2rem)] flex-col sm:max-w-xl"
                    onCloseAutoFocus={(e) => {
                        e.preventDefault();
                        returnTo()?.focus();
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>Query execution</DialogTitle>
                        <DialogDescription>
                            {entry.status === 'success' ? 'Succeeded' : 'Failed'} · {entry.connectionLabel} · {formatTime(entry.timestamp)}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
                        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
                            <dt className="text-fg3">Database</dt>
                            <dd className="min-w-0 truncate">{entry.database ?? 'Connection default'}</dd>
                            <dt className="text-fg3">Duration</dt>
                            <dd>{formatDuration(entry.durationMs)}</dd>
                            {entry.rows !== null && (
                                <>
                                    <dt className="text-fg3">Rows</dt>
                                    <dd>{entry.rows.toLocaleString()}</dd>
                                </>
                            )}
                            {entry.rowsAffected !== null && (
                                <>
                                    <dt className="text-fg3">Rows affected</dt>
                                    <dd>{entry.rowsAffected.toLocaleString()}</dd>
                                </>
                            )}
                        </dl>
                        {entry.status === 'failure' && (
                            <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger select-text">
                                {entry.failureMessage}
                            </p>
                        )}
                        <pre className="panel-fill max-h-64 flex-none overflow-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap select-text">
                            {entry.sql}
                        </pre>
                    </div>
                    <DialogFooter className="flex-none">
                        <Button
                            variant="ghost"
                            onClick={() => {
                                useQuery.getState().openQuery({
                                    sql: entry.sql,
                                    connectionId: entry.connectionId,
                                    database: entry.database,
                                });
                                onClose();
                            }}
                        >
                            Open in new tab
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
    onDetails: (from: HTMLElement | null) => void;
    onRerun: () => void;
    onCopy: () => void;
}) {
    const open = () =>
        useQuery.getState().openQuery({
            sql: entry.sql,
            connectionId: entry.connectionId,
            database: entry.database,
        });
    const actions = useRef<HTMLButtonElement>(null);

    return (
        <li className="group flex items-start gap-1 rounded-lg px-2 py-1.5 [contain-intrinsic-size:auto_3rem] [content-visibility:auto] hover:bg-fill">
            <button
                type="button"
                className="min-w-0 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                onClick={open}
            >
                <span className="flex min-w-0 items-center gap-1.5">
                    <span aria-hidden className={`size-1.5 flex-none rounded-full ${entry.status === 'success' ? 'bg-success' : 'bg-danger'}`} />
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg2" title={entry.sql.slice(0, 1000)}>
                        {entry.sql.slice(0, 300).replace(/\s+/g, ' ')}
                    </span>
                </span>
                <span
                    className="mt-1 flex min-w-0 gap-1 pl-3 text-[10px] text-fg3"
                    title={`${entry.status === 'success' ? 'Succeeded' : 'Failed'} · ${entrySummary(entry)}`}
                >
                    <span className={entry.status === 'success' ? 'sr-only' : 'flex-none'}>
                        {entry.status === 'success' ? 'Succeeded' : 'Failed ·'}
                    </span>
                    <span className="min-w-0 truncate">{entry.connectionLabel}</span>
                    <span className="flex-none">· {shortTime(entry.timestamp)}</span>
                </span>
            </button>
            <Popover>
                <PopoverTrigger asChild>
                    <Button
                        ref={actions}
                        variant="ghost"
                        size="icon"
                        className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100"
                        aria-label={`Actions for query from ${entry.connectionLabel} at ${formatTime(entry.timestamp)}`}
                        title="Query actions"
                    >
                        <MoreIcon aria-hidden />
                    </Button>
                </PopoverTrigger>
                <PopoverContent side="right" className="flex w-48 flex-col gap-1 p-1.5">
                    <Button variant="ghost" className="justify-start" onClick={open}>
                        Open in new tab
                    </Button>
                    <Button variant="ghost" className="justify-start" onClick={onRerun}>
                        Run again
                    </Button>
                    <Button variant="ghost" className="justify-start" onClick={onCopy}>
                        Copy SQL
                    </Button>
                    <Button variant="ghost" className="justify-start" onClick={() => onDetails(actions.current)}>
                        Execution details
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
    const detailsFrom = useRef<HTMLElement | null>(null);
    const search = useRef<HTMLInputElement>(null);
    const min = numberBound(filters.minDuration);
    const max = numberBound(filters.maxDuration);
    const checks = useFieldChecks<'min' | 'max'>({
        min: filters.minDuration !== '' && min === null && 'Enter milliseconds, 0 or more.',
        max:
            filters.maxDuration !== '' &&
            (max === null ? 'Enter milliseconds, 0 or more.' : min !== null && max < min && 'Make this no less than the minimum.'),
    });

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
                    ref={search}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    aria-label="Search query history"
                    placeholder="Search history"
                />
                <Popover>
                    <PopoverTrigger asChild>
                        <Button
                            variant="ghost"
                            aria-label={`History filters${filterCount ? `, ${filterCount} active` : ''}`}
                            title={`History filters${filterCount ? ` · ${filterCount} active` : ''}`}
                        >
                            <FilterIcon aria-hidden />
                            {filterCount > 0 && <span className="text-xs">{filterCount}</span>}
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent side="right" className="grid w-72 gap-3">
                        <Group>
                            <GroupRow label="Connection">
                                <Select value={filters.connectionId} onValueChange={(connectionId) => setFilters((s) => ({ ...s, connectionId }))}>
                                    <SelectTrigger>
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
                            </GroupRow>
                            <GroupRow label="Status">
                                <Select
                                    value={filters.status}
                                    onValueChange={(status) =>
                                        setFilters((s) => ({
                                            ...s,
                                            status: status === 'success' || status === 'failure' ? status : 'all',
                                        }))
                                    }
                                >
                                    <SelectTrigger>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent position="popper">
                                        <SelectItem value="all">All statuses</SelectItem>
                                        <SelectItem value="success">Succeeded</SelectItem>
                                        <SelectItem value="failure">Failed</SelectItem>
                                    </SelectContent>
                                </Select>
                            </GroupRow>
                        </Group>
                        <Group heading="Date">
                            {(['from', 'to'] as const).map((end) => (
                                <GroupRow key={end} label={end === 'from' ? 'From' : 'To'}>
                                    <DatePicker
                                        label={end === 'from' ? 'From' : 'To'}
                                        value={filters[end]}
                                        onChange={(day) => setFilters((s) => ({ ...s, [end]: day }))}
                                    />
                                </GroupRow>
                            ))}
                        </Group>
                        <Group heading="Duration in ms">
                            {(['min', 'max'] as const).map((end) => (
                                <GroupRow key={end} label={end === 'min' ? 'At least' : 'At most'} error={checks.errorOf(end)}>
                                    <Input
                                        {...checks.field(end)}
                                        inputMode="numeric"
                                        autoComplete="off"
                                        value={filters[`${end}Duration`]}
                                        onChange={(event) => setFilters((s) => ({ ...s, [`${end}Duration`]: event.target.value }))}
                                    />
                                </GroupRow>
                            ))}
                        </Group>
                        <div className="grid" {...checks.footer}>
                            <Button variant="ghost" onClick={() => setFilters(initialFilters)}>
                                Clear filters
                            </Button>
                        </div>
                    </PopoverContent>
                </Popover>
                <AlertDialog>
                    <AlertDialogTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Clear query history"
                            title="Clear query history"
                            disabled={entries.length === 0}
                        >
                            <DeleteIcon aria-hidden />
                        </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent
                        onCloseAutoFocus={(e) => {
                            // Once cleared, the button that opened this is disabled
                            if (useHistory.getState().entries.some((entry) => entry.workspaceId === workspaceId)) return;
                            e.preventDefault();
                            search.current?.focus();
                        }}
                    >
                        <AlertDialogHeader>
                            <AlertDialogTitle>Clear query history?</AlertDialogTitle>
                            <AlertDialogDescription>
                                This removes this workspace’s locally stored history. It doesn’t delete query tabs or change anything in your
                                databases.
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction
                                variant="destructive-solid"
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
                <p role="alert" className="px-1 text-xs text-danger">
                    {actionError}
                </p>
            )}
            {feedback && (
                <p role="status" className="px-1 text-xs text-success">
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
                                onDetails={(from) => {
                                    detailsFrom.current = from;
                                    setSelected(entry);
                                }}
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
            <HistoryDetails entry={selected} onClose={() => setSelected(null)} returnTo={() => detailsFrom.current} />
        </div>
    );
}

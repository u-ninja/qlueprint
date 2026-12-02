import { create } from 'zustand';
import { persist } from 'zustand/middleware';

const DEFAULT_RETENTION_DAYS = 30;
export const MAX_HISTORY_ENTRIES = 1_000;

type HistoryMetrics = {
    /** Rows returned by a result set, or null when the execution did not report a count */
    rows: number | null;
    /** Rows changed by a write, or null when the execution did not report a count */
    rowsAffected: number | null;
};

type HistoryEntryBase = {
    id: string;
    /** Original SQL as submitted, not formatted or normalised */
    sql: string;
    connectionId: string;
    connectionLabel: string;
    workspaceId: string;
    database: string | null;
    /** ISO-8601 timestamp */
    timestamp: string;
    durationMs: number;
};

/** A query execution, with success and failure kept distinct in the type system */
export type QueryHistoryEntry =
    (HistoryEntryBase & HistoryMetrics & { status: 'success' }) | (HistoryEntryBase & HistoryMetrics & { status: 'failure'; failureMessage: string });

type WithoutIdentity<T> = T extends unknown ? Omit<T, 'id' | 'timestamp'> : never;
export type NewQueryHistoryEntry = WithoutIdentity<QueryHistoryEntry> & {
    id?: string;
    timestamp?: string;
};

export type HistoryStatus = QueryHistoryEntry['status'];

/** Date bounds are inclusive Unix timestamps in milliseconds; duration bounds are inclusive. */
export type HistoryFilter = {
    text?: string;
    connectionId?: string;
    from?: number | null;
    to?: number | null;
    status?: HistoryStatus | 'all';
    minDurationMs?: number | null;
    maxDurationMs?: number | null;
};

export type HistoryState = {
    /** Newest first; capped at MAX_HISTORY_ENTRIES */
    entries: QueryHistoryEntry[];
    /** Days to keep entries, or null to keep them until manually cleared */
    retentionDays: number | null;
    addEntry: (entry: NewQueryHistoryEntry) => void;
    clearHistory: (workspaceId?: string) => void;
    setRetentionDays: (days: number | null) => void;
};

function isCount(value: unknown): value is number | null {
    return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

function isQueryHistoryEntry(value: unknown): value is QueryHistoryEntry {
    if (!value || typeof value !== 'object') return false;
    const entry = value as Record<string, unknown>;
    const baseIsValid =
        typeof entry.id === 'string' &&
        typeof entry.sql === 'string' &&
        typeof entry.connectionId === 'string' &&
        typeof entry.connectionLabel === 'string' &&
        typeof entry.workspaceId === 'string' &&
        (typeof entry.database === 'string' || entry.database === null) &&
        typeof entry.timestamp === 'string' &&
        Number.isFinite(Date.parse(entry.timestamp)) &&
        typeof entry.durationMs === 'number' &&
        Number.isFinite(entry.durationMs) &&
        entry.durationMs >= 0 &&
        isCount(entry.rows) &&
        isCount(entry.rowsAffected);

    return baseIsValid && (entry.status === 'success' || (entry.status === 'failure' && typeof entry.failureMessage === 'string'));
}

function isRetentionDays(value: unknown): value is number | null {
    return value === null || (typeof value === 'number' && Number.isInteger(value) && value > 0);
}

function newestFirst(entries: QueryHistoryEntry[]): QueryHistoryEntry[] {
    return [...entries].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
}

function pruneEntries(entries: QueryHistoryEntry[], retentionDays: number | null, now: number): QueryHistoryEntry[] {
    const cutoff = retentionDays === null ? -Infinity : now - retentionDays * 24 * 60 * 60 * 1_000;
    return newestFirst(entries.filter((entry) => Date.parse(entry.timestamp) >= cutoff)).slice(0, MAX_HISTORY_ENTRIES);
}

/**
 * Filter entries without changing their order or the supplied array.
 * Text matches SQL, connection label, database, and failure message, case-insensitively.
 */
export function filterHistory(entries: readonly QueryHistoryEntry[], filter: HistoryFilter): QueryHistoryEntry[] {
    const text = filter.text?.trim().toLocaleLowerCase();
    return entries.filter((entry) => {
        const time = Date.parse(entry.timestamp);
        if (text) {
            const searchable = [entry.sql, entry.connectionLabel, entry.database ?? '', entry.status === 'failure' ? entry.failureMessage : '']
                .join('\n')
                .toLocaleLowerCase();
            if (!searchable.includes(text)) return false;
        }
        if (filter.connectionId && entry.connectionId !== filter.connectionId) return false;
        if (filter.status && filter.status !== 'all' && entry.status !== filter.status) return false;
        if (filter.from != null && time < filter.from) return false;
        if (filter.to != null && time > filter.to) return false;
        if (filter.minDurationMs != null && entry.durationMs < filter.minDurationMs) return false;
        if (filter.maxDurationMs != null && entry.durationMs > filter.maxDurationMs) return false;
        return true;
    });
}

type PersistedHistory = Pick<HistoryState, 'entries' | 'retentionDays'>;

export const useHistory = create<HistoryState>()(
    persist(
        (set) => ({
            entries: [],
            retentionDays: DEFAULT_RETENTION_DAYS,
            addEntry: (entry) =>
                set((state) => {
                    const completeEntry: QueryHistoryEntry = {
                        ...entry,
                        id: entry.id ?? crypto.randomUUID(),
                        timestamp: entry.timestamp ?? new Date().toISOString(),
                    };
                    return {
                        entries: pruneEntries([completeEntry, ...state.entries], state.retentionDays, Date.now()),
                    };
                }),
            clearHistory: (workspaceId) =>
                set((state) => ({
                    entries: workspaceId === undefined ? [] : state.entries.filter((entry) => entry.workspaceId !== workspaceId),
                })),
            setRetentionDays: (days) => {
                if (!isRetentionDays(days)) return;
                set((state) => ({
                    retentionDays: days,
                    entries: pruneEntries(state.entries, days, Date.now()),
                }));
            },
        }),
        {
            name: 'qc-query-history',
            version: 1,
            partialize: ({ entries, retentionDays }) => ({ entries, retentionDays }),
            merge: (persisted, current) => {
                const saved = (persisted ?? {}) as Partial<PersistedHistory>;
                const entries = Array.isArray(saved.entries) ? saved.entries.filter(isQueryHistoryEntry) : current.entries;
                const retentionDays = isRetentionDays(saved.retentionDays) ? saved.retentionDays : current.retentionDays;
                return {
                    ...current,
                    retentionDays,
                    entries: pruneEntries(entries, retentionDays, Date.now()),
                };
            },
        },
    ),
);

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { commands, type QueryOutput, type QueryPlan, type ResultColumn, type ResultSet } from '@/bindings';
import { count } from '@/lib/utils';
import { errorMessage, useConnections, type Connection } from './connections';
import { filterSql, type ColumnFilter } from '@/lib/column-filter';
import { quoteName, sqlValue } from '@/lib/sql-quote';
import { tableKey } from '@/lib/table-details';
import { within } from '@/lib/schema-graph';
import { sourceTable } from '@/lib/columns';
import { rowsAsInsert } from '@/lib/row-copy';
import { markAccepted, splitStatements } from '@/lib/sql-lint';
import { useHistory } from './history';
import { inShownWorkspace, useUi } from './ui';
import { newTabTarget } from './shown';
import { tabTarget } from '@/lib/shown';
import { moveId, tabIds } from '@/lib/tab-order';
import { createRuns, exportKey, idle, isStopped, stoppedOf, stoppedText, type RunState } from '@/lib/runs';
import { isSavingSqlFile, saveSqlFile } from './sql-files';

export type Message = { at: Date; ok: boolean; text: string };

/** `stopped`: the user stopped it ("Stopped after 3.2 s"), which isn't a failure; `error` is Rust's own words */
export type Outcome = { ok: true; output: QueryOutput } | { ok: false; error: string; stopped?: string };

/** The runs in flight by tab id: Stop, closing the tab and disconnecting end them by the id Rust knows them by */
export const runs = createRuns((runId) => commands.cancelQuery(runId));

export type Sort = { column: string; desc: boolean };

/** A query tab's last Explain; the previous outcome stays while a new one is in flight */
export type Plan = {
    runningSince: number | null;
    outcome: { ok: true; plan: QueryPlan } | { ok: false; error: string } | null;
};

/** One row's staged cell edits, or a row staged to be added or removed */
export type RowEdit = {
    /** Primary key column → value as loaded: the UPDATE finds the row by these, so editing the key itself is safe.
     * A new row's is a made-up id under '', never a real key */
    pk: [string, string][];
    /** Changed column → its loaded value and the new one. A new row's columns are all `from: null`; one left out takes its default */
    changes: Record<string, { from: string | null; to: string | null }>;
    op?: 'insert' | 'delete';
};

/** One cell's new value; `from` is its loaded value, and staging that unstages the cell */
export type CellEdit = { pk: RowEdit['pk']; column: string; from: string | null; to: string | null };

/** The rows (`rowKey`) one undo step changed: each one's staged state before and after (undefined: nothing staged) */
type RowStep = { key: string; before: RowEdit | undefined; after: RowEdit | undefined }[];

/** A query sheet: its own draft, its own connection and database, and its own last result */
export type QueryTab = RunState & {
    id: string;
    title: string;
    /** What's in the editor now */
    sql: string;
    /** What was last saved; saved SQL and its optional file path survive a restart */
    saved: string;
    /** Set for a query opened from a SQL file */
    filePath: string | null;
    /** Picked in the toolbar; null (or a connection that's closed) means "the most recently opened connection" */
    connectionId: string | null;
    /** Picked in the toolbar for connectionId; null means the connection's own database */
    database: string | null;
    /** When the current run started, null while idle */
    runningSince: number | null;
    /** Kept while a new run is in flight so the panel can show it as stale instead of blanking */
    last: Outcome | null;
    /** What produced `last`, so "Load all rows" can run it again */
    lastRun: { connectionId: string; database: string; sql: string } | null;
    /** The order the database put `last` in: a cut-off result is sorted by running it again */
    serverSort: Sort | null;
    /** Separate from `last`: explaining doesn't replace the results */
    plan: Plan | null;
};

/** A table opened from the explorer: its own tab with just its rows, no editor */
export type TableTab = RunState & {
    /** connection, database, schema and table, so opening the same table again finds this tab */
    id: string;
    connectionId: string;
    database: string;
    schema: string;
    table: string;
    /** A SQL condition the database applies; '' for none */
    where: string;
    /** Column filters from the grid's menus, ANDed with `where`; at most one per column */
    filters: ColumnFilter[];
    /** Ordered by the database, so it holds for the whole table, not just the loaded rows */
    sort: Sort | null;
    /** Rows to load: ROW_CAP by default, up to ALL_ROWS */
    limit: number;
    runningSince: number | null;
    outcome: Outcome | null;
    /** Staged cell edits by row (`rowKey` of its primary key), saved together in one transaction */
    edits: Record<string, RowEdit>;
    /** The rows each change touched, newest last, for undo; a fill or paste is one step */
    undo: RowStep[];
    redo: RowStep[];
    /** Why the last save failed, or why a reload was held back; shown in the footer and the Changes panel */
    editsError: string | null;
    saving: boolean;
    /** A cell (`rowKey` and column name) the grid should select and scroll to, once; it clears it */
    focus: { row: string; column: string } | null;
    /** How the database runs this tab's SELECT, once explained */
    plan: Plan | null;
};

/** A table's connections drawn as a graph (`table`), or a whole schema's (null): its own tab, edited in place */
export type GraphTab = {
    id: string;
    connectionId: string;
    database: string;
    schema: string;
    table: string | null;
    /** The tables whose connected tables are shown too; a table's own "Show connected" adds it */
    expanded: string[];
};

/** One graph's tab id, so opening the same one again finds its tab; apart from table tab ids */
export const graphKey = (t: Pick<GraphTab, 'connectionId' | 'database' | 'schema' | 'table'>) =>
    JSON.stringify(['graph', t.connectionId, t.database, t.schema, t.table]);

type QueryState = {
    /** At least one, in tab order */
    queries: QueryTab[];
    /** The query tab the editor shows: the active tab, or the last query tab used before a table tab */
    currentQuery: string;
    /** Open table tabs, after the query tabs */
    tables: TableTab[];
    /** Open graph tabs, after the table tabs */
    graphs: GraphTab[];
    /** Every tab's id in strip order; read it with `tabIds`, which adds the ones just opened */
    tabOrder: string[];
    /** The shown tab: a query, table or graph */
    activeTab: string;
    /** Run executes the editor selection instead of the whole script when there is one */
    hasSelection: boolean;
    /** Set by the editor on mount; reads the selection only when Run needs it */
    readSelection: () => string;
    /** Newest last, capped at 500 */
    messages: Message[];
    fileError: string | null;
    setFileError: (error: string | null) => void;
    /** Opens SQL in a new tab; used by file open and query history */
    openQuery: (input: { sql: string; title?: string; filePath?: string | null; connectionId?: string | null; database?: string | null }) => string;
    /** Records a successful disk save without treating newer editor changes as saved */
    markFileSaved: (workspace: string, id: string, filePath: string, savedSql: string, title?: string) => void;
    setSql: (sql: string) => void;
    setHasSelection: (hasSelection: boolean) => void;
    setReadSelection: (read: () => string) => void;
    /** The current query tab's connection; its database goes back to the connection's own */
    setConnectionId: (id: string) => void;
    /** The current query tab's database */
    setDatabase: (database: string) => void;
    /** Runs the current query tab, or reloads the table when a table tab is shown */
    run: (sql?: string) => Promise<void>;
    /** Explains the current query tab's selection or script, without running it unless `analyze`; shows the Plan tab */
    explain: (analyze?: boolean) => Promise<void>;
    /** Runs the current query tab's last statement again, keeping all its rows */
    /** Runs result set `at`'s statement again keeping every row (up to ALL_ROWS) */
    loadAllRows: (at?: number) => Promise<void>;
    /** Runs the current query tab's cut-off result again, ordered by the database (null: unordered);
     * false (logged) when it can't, and the caller sorts the loaded rows instead */
    sortResult: (sort: Sort | null) => Promise<boolean>;
    newQuery: () => void;
    /** Saves a query tab (the current one by default): its SQL is what comes back after a restart */
    save: (id?: string) => void;
    renameQuery: (id: string, title: string) => void;
    /** A copy of a query tab, unsaved, right after it */
    duplicateQuery: (id: string) => void;
    /** Opens (or focuses and reloads) a tab with the table's first rows; `filters` replace the tab's filter and WHERE. `show` false opens it behind the current tab */
    openTable: (connectionId: string, database: string, schema: string, table: string, filters?: ColumnFilter[], show?: boolean) => Promise<void>;
    /** Changes a table tab's filter or order and reloads it */
    queryTable: (id: string, change: Partial<Pick<TableTab, 'where' | 'sort' | 'filters' | 'limit'>>) => Promise<void>;
    /** Stages cells' new values (null for NULL) on a table tab as one undo step; back to the loaded value unstages a cell */
    stageEdits: (id: string, cells: CellEdit[]) => void;
    /** Steps the staged edits back, or forward with `redo` */
    undoEdits: (id: string, redo?: boolean) => void;
    discardEdits: (id: string) => void;
    /** Stages new rows (column → value; a column left out takes its default) as one undo step */
    addRows: (id: string, rows: Record<string, string | null>[]) => void;
    /** Stages rows to be deleted, or with `restore` takes that back; a new row is just dropped */
    deleteRows: (id: string, pks: RowEdit['pk'][], restore?: boolean) => void;
    /** Takes back everything staged on a row (its `rowKey`) */
    revertRow: (id: string, key: string) => void;
    /** Shows a table tab, with one cell selected in its grid when given; null also clears it once the grid has taken it */
    focusCell: (id: string, cell: TableTab['focus']) => void;
    /** Saves a table tab's edits in one transaction and reloads it; false (error in the Changes panel, opened) when that failed */
    saveEdits: (id: string) => Promise<boolean>;
    /** Opens (or shows) the graph of a table and the tables connected to it; no table: the whole schema */
    openGraph: (connectionId: string, database: string, schema: string, table: string | null) => void;
    /** Shows the tables connected to `table` in a graph tab too */
    expandGraph: (id: string, table: string) => void;
    closeTab: (id: string) => void;
    /** After a database (or one schema of it) is renamed or dropped: closes its table and graph tabs and,
     * for a whole database, leaves its query tabs with no connection until one is chosen */
    retarget: (connectionId: string, database: string, schema?: string) => void;
    /** Tabs waiting on "Save changes?" before they close */
    closing: string[];
    /** Closes tabs, first asking about unsaved changes when any have them */
    requestClose: (ids: string[]) => void;
    /** Answers "Save changes?": save the unsaved ones and close, close without saving, or (null) keep them open.
     * A table tab whose edits fail to save stays open, showing why */
    finishClose: (save: boolean | null) => Promise<void>;
    setActiveTab: (id: string) => void;
    /** The other workspaces' tabs, by workspace id, while one is shown */
    parked: Record<string, Tabs>;
    /** Changes on every workspace switch, even when switching back. */
    workspaceRevision: number;
    /** Explains a table tab's SELECT (its WHERE, filters and order), without running it unless `analyze` */
    explainTable: (id: string, analyze?: boolean) => Promise<void>;
    /** Puts tab `id` where tab `to` is in the strip */
    moveTab: (id: string, to: string) => void;
    /** Shows another workspace: parks this one's tabs and brings back its own */
    switchWorkspace: (id: string) => void;
    /** Forgets a workspace's parked tabs (a removed one) */
    dropWorkspace: (id: string) => void;
    /** Stops what tab `id` (default: the one on show) is running. Harmless when nothing is, or it has just ended */
    stop: (id?: string) => void;
};

/** One workspace's tabs */
type Tabs = Pick<QueryState, 'queries' | 'tables' | 'graphs' | 'tabOrder' | 'currentQuery' | 'activeTab'>;
const NO_TABS: Tabs = { queries: [], tables: [], graphs: [], tabOrder: [], currentQuery: '', activeTab: '' };

/** The query tab the editor and results panel show */
export function currentQuery(s: Pick<QueryState, 'queries' | 'currentQuery'>) {
    return s.queries.find((q) => q.id === s.currentQuery) ?? s.queries[0] ?? NO_QUERY;
}

/** Stands in when every query tab is closed, so readers needn't check; nothing writes to it (its id matches no tab) */
export const NO_QUERY: QueryTab = { ...queryTab(''), id: '' };

/** Rows a result keeps by default, and when all are asked for: query.rs MAX_ROWS and ALL_ROWS */
export const ROW_CAP = 1000;
export const ALL_ROWS = 100_000;

/**
 * One statement that only reads, so running it again to load all its rows changes nothing.
 * A script, or anything that writes, would repeat its changes.
 */
export function rerunnable(sql: string) {
    const text = sql.trim().replace(/;\s*$/, '');
    return (
        !text.includes(';') &&
        // SQL Server runs `SELECT … SELECT …` without a `;` as two statements
        splitStatements(text).length === 1 &&
        /^(select|with|show|values|table|explain|describe|desc|pragma)\b/i.test(text) &&
        !/\b(insert|update|delete|merge|into)\b/i.test(text)
    );
}

function log(ok: boolean, text: string) {
    useQuery.setState((s) => ({ messages: [...s.messages.slice(-499), { at: new Date(), ok, text }] }));
}

/** Runs SQL on a connection, the outcome either way, and logs it to Messages */
/** Explains `sql`, showing the previous plan dimmed meanwhile (`set`), and logs how it went. `what` names
 * what was explained, after "Explain" */
async function runExplain(
    tabId: string,
    previous: Plan | null,
    connectionId: string,
    sql: string,
    database: string,
    analyze: boolean,
    what: string,
    set: (plan: Plan) => void,
) {
    const since = Date.now();
    const label = `${analyze ? 'Explain analyze' : 'Explain'}${what}`;
    const outcome = await track(
        tabId,
        // A stopped explain leaves the plan before it
        ({ runningSince }) => set({ runningSince, outcome: previous?.outcome ?? null }),
        async (runId): Promise<NonNullable<Plan['outcome']> & { stopped?: string }> => {
            try {
                const plan = await commands.explainQuery(runId, connectionId, sql, database, analyze);
                log(true, `${label}: ${count(plan.nodes.length, 'step')} · ${(Date.now() - since).toLocaleString()} ms`);
                return { ok: true, plan };
            } catch (error) {
                const message = errorMessage(error);
                if (!isStopped(error)) {
                    log(false, message);
                    return { ok: false, error: message };
                }
                const stopped = stoppedText(Date.now() - since, message);
                log(true, `${label}: ${stopped}`);
                return { ok: false, error: message, stopped };
            }
        },
        since,
    );
    if (outcome) set({ runningSince: null, outcome });
}

/**
 * `firstRows`: one read statement, so the database may stop at the row cap instead of sending every row to be counted.
 * `runId`: what Stop names it by (`runs.start`); a call nobody can stop gets its own
 */
async function execute(
    connectionId: string,
    sql: string,
    database: string,
    runId: string = crypto.randomUUID(),
    allRows = false,
    firstRows = !allRows && rerunnable(sql),
): Promise<Outcome> {
    const since = Date.now();
    let outcome: Outcome;
    try {
        outcome = { ok: true, output: await commands.runQuery(runId, connectionId, sql, database, allRows, firstRows) };
    } catch (error) {
        const message = errorMessage(error);
        outcome = isStopped(error) ? { ok: false, error: message, stopped: stoppedText(Date.now() - since, message) } : { ok: false, error: message };
    }
    // Stopping is the person's own doing, so it isn't logged as a failure
    log(outcome.ok || !!outcome.stopped, outcome.ok ? summary(outcome.output) : (outcome.stopped ?? outcome.error));
    return outcome;
}

/**
 * One stoppable run of tab `tabId`: registers it, tells `update` it began (`runningSince`, no stopped note), awaits
 * `work` (which passes the run id on to Rust) and unregisters. The outcome comes back for the caller to store along
 * with `...idle`. A stopped run is settled here (`update` gets its "Stopped after…" note, the tab's earlier results
 * stay) and gives null
 */
async function track<T extends object>(
    tabId: string,
    update: (patch: { runningSince: number | null; stopped?: string | null }) => void,
    work: (runId: string) => Promise<T>,
    since = Date.now(),
): Promise<T | null> {
    const runId = runs.start(tabId);
    update({ runningSince: since, ...idle });
    const outcome = await work(runId).finally(() => runs.end(tabId, runId));
    const stopped = stoppedOf(outcome);
    if (stopped === null) return outcome;
    update({ runningSince: null, stopped });
    return null;
}

/**
 * Runs a script. Several read-only statements share no state (no variables, temp tables or USE),
 * so each runs at once on its own pooled connection: the wait is the slowest, not the sum. Their
 * results come back as one outcome, the last statement's with the others in `earlier`, as a
 * script run returns them. Anything else runs as one script, in order, on one session
 */
async function executeScript(connectionId: string, sql: string, database: string, runId: string): Promise<Outcome> {
    const statements = splitStatements(sql).map((st) => st.text);
    if (statements.length < 2 || statements.length > MAX_PARALLEL || !statements.every(rerunnable))
        return execute(connectionId, sql, database, runId);
    // One id for all of them: Stop ends the lot
    const outcomes = await Promise.all(statements.map((st) => execute(connectionId, st, database, runId, false, true)));
    const failed = outcomes.find((o) => !o.ok);
    if (failed) return failed;
    const outputs = outcomes.flatMap((o) => (o.ok ? [o.output] : []));
    const last = outputs[outputs.length - 1];
    return {
        ok: true,
        output: {
            ...last,
            elapsedMs: Math.max(...outputs.map((o) => o.elapsedMs)),
            earlier: outputs.slice(0, -1).map(toResultSet),
        },
    };
}

/** Statements run side by side at most (the SQL Server pool holds 4 connections, the rest wait their turn) */
const MAX_PARALLEL = 8;

type Run = NonNullable<QueryTab['lastRun']>;

/** A run's result sets in order: the script's earlier ones, then the last statement's when it
 * returned rows. One set for a single statement (or a failure) */
export function resultSets(last: Outcome | null): Outcome[] {
    // `earlier` is missing when the app's Rust side predates it (a dev build not yet rebuilt)
    if (!last?.ok || !last.output.earlier?.length) return last ? [last] : [];
    const { output } = last;
    const earlier: Outcome[] = output.earlier.map((r) => ({ ok: true, output: { ...r, elapsedMs: output.elapsedMs, earlier: [] } }));
    return output.columns.length ? [...earlier, last] : earlier;
}

/** The statement each result set came from, when the read statements line up one to one with the
 * sets; otherwise none is guessed (empty) */
export function resultStatements(run: Run, sets: number): string[] {
    if (sets <= 1) return [run.sql];
    const reads = splitStatements(run.sql)
        .map((st) => st.text)
        .filter(rerunnable);
    return reads.length === sets ? reads : [];
}

const toResultSet = ({ columns, rows, truncated, rowsAffected, capped }: QueryOutput): ResultSet => ({
    columns,
    rows,
    truncated,
    rowsAffected,
    capped,
});

/** `last` with result set `at` changed (Result 1 is the first of `earlier`, the last one the output itself) */
function updateSet(last: Outcome, at: number, change: Partial<ResultSet>): Outcome {
    if (!last.ok) return last;
    const { earlier } = last.output;
    if (at >= earlier.length) return { ok: true, output: { ...last.output, ...change } };
    return { ok: true, output: { ...last.output, earlier: earlier.map((set, i) => (i === at ? { ...set, ...change } : set)) } };
}

/** COUNT(*) over a read statement; a trailing ORDER BY goes (a derived table can't keep one), unless paging needs it */
function countSql(sql: string) {
    const text = sql.trim().replace(/;\s*$/, '');
    const order = /\border\s+by\s+[^()]*$/i.exec(text);
    const body = order && !/\b(offset|fetch|limit)\b/i.test(order[0]) ? text.slice(0, order.index) : text;
    return `SELECT COUNT(*) FROM (\n${body}\n) AS counted`;
}

/** Counts, in the background, the sets the database stopped sending after the first rows, so they
 * read "1,000 of 113,992" instead of "1,000+". A count that fails leaves the set as it was */
async function countCapped(tabId: string, run: Run, last: Outcome, update: (id: string, patch: Partial<QueryTab>) => void) {
    const sets = resultSets(last);
    const statements = resultStatements(run, sets.length);
    if (!sets.some((set, i) => set.ok && set.output.capped && statements[i])) return;
    // Its own run, so closing the tab or disconnecting ends the counts too
    const runId = runs.start(tabId);
    const totals = await Promise.all(
        sets.map(async (set, i) => {
            if (!set.ok || !set.output.capped || !statements[i]) return null;
            try {
                const { rows } = await commands.runQuery(runId, run.connectionId, countSql(statements[i]), run.database, false, false);
                const total = Number(rows[0]?.[0]);
                return Number.isFinite(total) ? total : null;
            } catch {
                return null;
            }
        }),
    ).finally(() => runs.end(tabId, runId));
    if (totals.every((t) => t === null)) return;
    const tab = useQuery.getState().queries.find((q) => q.id === tabId);
    // A newer run, a sort or Load all replaced it meanwhile
    if (tab?.last !== last) return;
    const counted = totals.reduce<Outcome>(
        (out, total, i) => (total === null ? out : updateSet(out, i, { rowsAffected: total, capped: false })),
        last,
    );
    update(tabId, { last: counted });
}

/** A row's key in `TableTab.edits`: its primary key values, in key order */
export const rowKey = (pk: RowEdit['pk']) => JSON.stringify(pk.map(([, v]) => v));

// Counted once per `edits` object: the tab strip, footer, top bar and Changes panel all ask on every store change
const counts = new WeakMap<TableTab['edits'], number>();

/** Cells changed across all rows; a row added or deleted counts once */
export function editCount({ edits }: Pick<TableTab, 'edits'>) {
    let n = counts.get(edits);
    if (n === undefined) {
        n = Object.values(edits).reduce((sum, r) => sum + (r.op ? 1 : Object.keys(r.changes).length), 0);
        counts.set(edits, n);
    }
    return n;
}

/** Cells changed across every table tab */
export const totalEdits = (s: Pick<QueryState, 'tables'>) => s.tables.reduce((n, t) => n + editCount(t), 0);

/** Sets one cell in `edits`, a copy the caller owns, to `to`; undefined or the loaded value unstages it */
function setCell(edits: TableTab['edits'], { pk, column, from, to }: CellEdit) {
    const key = rowKey(pk);
    const changes = { ...edits[key]?.changes };
    if (to === from) delete changes[column];
    else changes[column] = { from, to };
    const op = edits[key]?.op;
    // An added or deleted row stays staged with no cell changes
    if (Object.keys(changes).length || op) edits[key] = { pk, changes, ...(op && { op }) };
    else delete edits[key];
}

/** One statement Save runs, and the staged row it writes */
export type PlannedStatement = { row: RowEdit; sql: string };

/** DELETEs, then one UPDATE per edited row (`UPDATE t SET "a" = 'x', "b" = NULL WHERE <its loaded primary key>`),
 * then INSERTs, so a key deleted can be added again: the order Save runs them in. Numeric columns stay the exact
 * text the database sent. Pass one row to get just its statement. These carry row data: show them, never log them */
export function editPlan(kind: Connection['kind'], schema: string, table: string, columns: ResultColumn[], rows: RowEdit[]): PlannedStatement[] {
    const numeric = new Set(columns.filter((c) => c.kind === 'number').map((c) => c.name));
    const assign = ([c, v]: [string, string | null]) => `${quoteName(kind, c)} = ${sqlValue(v, numeric.has(c), kind)}`;
    const name = qualifiedName(kind, schema, table);
    const of = (op: RowEdit['op'], sql: (r: RowEdit) => string) => rows.filter((r) => r.op === op).map((row) => ({ row, sql: sql(row) }));
    return [
        ...of('delete', (r) => `DELETE FROM ${name} WHERE ${r.pk.map(assign).join(' AND ')}`),
        ...of(undefined, (r) => {
            const set = Object.entries(r.changes).map(([c, { to }]) => assign([c, to]));
            return `UPDATE ${name} SET ${set.join(', ')} WHERE ${r.pk.map(assign).join(' AND ')}`;
        }),
        ...of('insert', (r) => {
            const set = Object.entries(r.changes);
            if (!set.length) return kind === 'mysql' ? `INSERT INTO ${name} () VALUES ()` : `INSERT INTO ${name} DEFAULT VALUES`;
            const cols = set.map(([c]) => ({ name: c, kind: numeric.has(c) ? 'number' : 'text' }));
            // The clipboard's INSERT, without its closing semicolon
            return rowsAsInsert(kind, name, cols, [set.map(([, { to }]) => to)]).slice(0, -1);
        }),
    ];
}

/** What `applyEdits` is sent: `editPlan`'s SQL, so Save and the "View SQL" preview can't drift */
export const editStatements = (...args: Parameters<typeof editPlan>) => editPlan(...args).map((s) => s.sql);

/** A tab's own connection while it's open. Never another one in its place: a statement written for one
 * server must not run on a different one */
export function activeConnection(connections: Connection[], id: string | null) {
    return connections.find((c) => c.id === id);
}

/** `schema.table`, quoted for the engine */
export function qualifiedName(kind: Connection['kind'], schema: string, table: string) {
    return `${quoteName(kind, schema)}.${quoteName(kind, table)}`;
}

/** LIMIT (SQL Server: TOP) matches the Rust row cap (query.rs MAX_ROWS) so a huge table isn't read to the end */
export function selectSql(
    kind: Connection['kind'],
    schema: string,
    table: string,
    where = '',
    sort: Sort | null = null,
    filters: ColumnFilter[] = [],
    limit = ROW_CAP,
) {
    const from = fromClause(kind, schema, table, where, sort, filters);
    return kind === 'mssql' ? `SELECT TOP (${limit}) ${from}` : `SELECT ${from} LIMIT ${limit}`;
}

/** `* FROM table WHERE … ORDER BY …`, with no row limit: what a whole-table export reads, and selectSql's body */
export function fromClause(
    kind: Connection['kind'],
    schema: string,
    table: string,
    where = '',
    sort: Sort | null = null,
    filters: ColumnFilter[] = [],
) {
    const order = sort ? ` ORDER BY ${quoteName(kind, sort.column)} ${sort.desc ? 'DESC' : 'ASC'}` : '';
    return `* FROM ${qualifiedName(kind, schema, table)}${whereClause(kind, where, filters)}${order}`;
}

/** " WHERE (…) AND (…)": the typed condition and each column filter, or '' for none. Each part is
 * parenthesized so a condition with OR can't change how the clause reads */
export function whereClause(kind: Connection['kind'], where: string, filters: ColumnFilter[]) {
    const parts = [where.trim(), ...filters.map((f) => filterSql(f, quoteName(kind, f.column), kind))].filter(Boolean);
    return parts.length ? ` WHERE ${parts.map((p) => `(${p})`).join(' AND ')}` : '';
}

/** The tab's database pick when it was made for this connection, else the one Rust says the connection is in */
export function activeDatabase(connection: Connection, tab: Pick<QueryTab, 'connectionId' | 'database'>) {
    return (tab.connectionId === connection.id && tab.database) || connection.database;
}

/** "2 rows · 12 ms", "3 rows affected · 4 ms", with a note when the row cap cut it short */
export function summary({ columns, rowsAffected, rows, truncated, capped, elapsedMs }: QueryOutput) {
    if (capped) return `First ${count(rows.length, 'row')}, the rest not fetched · ${elapsedMs.toLocaleString()} ms`;
    const what = `${count(rowsAffected, 'row')}${columns.length ? '' : ' affected'}`;
    const shown = truncated ? `, first ${rows.length.toLocaleString()} shown` : '';
    return `${what}${shown} · ${elapsedMs.toLocaleString()} ms`;
}

/** A new query tab; `from` passes on its connection and database, like opening a new script in the same place */
function queryTab(title: string, from?: Pick<QueryTab, 'connectionId' | 'database'>): QueryTab {
    return {
        id: crypto.randomUUID(),
        title,
        sql: '',
        saved: '',
        filePath: null,
        connectionId: from?.connectionId ?? null,
        database: from?.database ?? null,
        ...idle,
        runningSince: null,
        last: null,
        lastRun: null,
        serverSort: null,
        plan: null,
    };
}

/** A result's statement again, its rows ordered by the database: by column number, so duplicate or
 * unquotable column names don't matter. SQL Server refuses it when the statement has its own ORDER BY */
export function sortedSql(sql: string, columns: QueryOutput['columns'], sort: Sort | null) {
    const index = sort ? columns.findIndex((c) => c.name === sort.column) : -1;
    if (!sort || index < 0) return sql;
    return `SELECT * FROM (\n${sql.trim().replace(/;\s*$/, '')}\n) AS sorted ORDER BY ${index + 1} ${sort.desc ? 'DESC' : 'ASC'}`;
}

/** "Query 3": one past the highest number in use, so closing Query 2 doesn't hand its name to a new tab */
function nextTitle(queries: QueryTab[]) {
    const used = queries.map((q) => Number(/^Query (\d+)$/.exec(q.title)?.[1] ?? 0));
    return `Query ${Math.max(0, ...used) + 1}`;
}

// persist writes after every set(), i.e. every keystroke; batch those into one write per pause
let pending: { name: string; value: string } | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
function flush() {
    clearTimeout(timer);
    if (pending) localStorage.setItem(pending.name, pending.value);
    pending = undefined;
}
const debouncedLocalStorage = {
    getItem: (name: string) => localStorage.getItem(name),
    setItem: (name: string, value: string) => {
        pending = { name, value };
        clearTimeout(timer);
        timer = setTimeout(flush, 400);
    },
    removeItem: (name: string) => localStorage.removeItem(name),
};
// Don’t lose the last 400 ms of typing when the window closes
window.addEventListener('pagehide', flush);

type SavedTab = Pick<QueryTab, 'id' | 'title' | 'saved' | 'filePath' | 'connectionId' | 'database'>;
/** The shown workspace's saved query tabs, and the parked workspaces' (workspace: whose `queries` are) */
type Saved = {
    queries: SavedTab[];
    currentQuery: string;
    workspace?: string;
    parked?: Record<string, { queries: SavedTab[]; currentQuery: string }>;
};

/** Saved query text and an optional file path survive a restart, in strip order */
const savedTabs = (tabs: Tabs): SavedTab[] =>
    tabIds(tabs)
        .flatMap((id) => tabs.queries.find((q) => q.id === id) ?? [])
        .filter((q) => q.saved !== '' || q.filePath !== null)
        .map(({ id, title, saved, filePath, connectionId, database }) => ({ id, title, saved, filePath, connectionId, database }));

/** The parked workspaces' saved tabs. Persisting runs on every change (each keystroke); parked
 * workspaces change only on a switch, so their part is worked out once per switch */
let parkedCache: { from: QueryState['parked']; saved: NonNullable<Saved['parked']> } | null = null;
function savedParked(parked: QueryState['parked']) {
    if (parkedCache?.from !== parked) {
        const saved = Object.fromEntries(Object.entries(parked).map(([id, p]) => [id, { queries: savedTabs(p), currentQuery: p.currentQuery }]));
        parkedCache = { from: parked, saved };
    }
    return parkedCache.saved;
}

/** Saved tabs back as tabs, the last shown one current. Tabs saved before tabs had their own
 * connection come back with none: the toolbar asks for one */
function restoreTabs(queries: SavedTab[] | undefined, current: string | undefined): Tabs {
    if (!queries?.length) return NO_TABS;
    const restored = queries.map((q) => ({
        ...queryTab(q.title),
        ...q,
        sql: q.saved,
        filePath: q.filePath ?? null,
        connectionId: q.connectionId ?? null,
        database: q.database ?? null,
    }));
    const shown = restored.some((q) => q.id === current) ? current! : restored[0].id;
    return { queries: restored, tables: [], graphs: [], tabOrder: restored.map((q) => q.id), currentQuery: shown, activeTab: shown };
}

/** A query tab has unsaved changes, or a table tab unsaved edits */
/** A table tab before its first load */
export const newTableTab = (t: Pick<TableTab, 'connectionId' | 'database' | 'schema' | 'table'>): TableTab => ({
    ...t,
    id: tableKey(t),
    where: '',
    filters: [],
    sort: null,
    limit: ROW_CAP,
    ...idle,
    runningSince: null,
    outcome: null,
    edits: {},
    undo: [],
    redo: [],
    editsError: null,
    saving: false,
    focus: null,
    plan: null,
});

export const isDirty = (t: QueryTab | TableTab) => ('edits' in t ? editCount(t) > 0 : t.sql !== t.saved);

export const useQuery = create<QueryState>()(
    persist(
        (set, get) => {
            const updateQuery = (id: string, patch: Partial<QueryTab>) =>
                set((s) => ({ queries: s.queries.map((q) => (q.id === id ? { ...q, ...patch } : q)) }));
            const updateTable = (id: string, patch: Partial<TableTab>) =>
                set((s) => ({ tables: s.tables.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));

            /** Changes a copy of a table tab's edits as one undo step; `change` returns the rows it touched (none: no step) */
            const changeEdits = (id: string, change: (edits: TableTab['edits']) => string[]) => {
                const tab = get().tables.find((t) => t.id === id);
                if (!tab) return;
                const edits = { ...tab.edits };
                const touched = [...new Set(change(edits))];
                if (!touched.length) return;
                const step = touched.map((key) => ({ key, before: tab.edits[key], after: edits[key] }));
                updateTable(id, { edits, undo: [...tab.undo.slice(-99), step], redo: [], editsError: null });
            };

            /** True, with the reason in the footer, while a table tab has unsaved edits: new rows would drop them */
            const holdEdits = (id: string) => {
                const tab = get().tables.find((t) => t.id === id);
                if (!tab || !isDirty(tab)) return false;
                const n = editCount(tab);
                updateTable(id, {
                    editsError: `Save or discard ${n === 1 ? 'this change' : `these ${n} changes`} before reloading, filtering or sorting.`,
                });
                return true;
            };

            /** What Run and Explain act on: the current query tab, its connection, and the selection or else the whole script */
            const target = () => {
                const s = get();
                const tab = currentQuery(s);
                const connection = tab === NO_QUERY ? undefined : activeConnection(useConnections.getState().connections, tab.connectionId);
                return { tab, connection, text: s.readSelection().trim() || tab.sql.trim() };
            };

            /** (Re)loads a table tab with its current filter and order; the old rows stay up while it does */
            const loadTable = async (id: string) => {
                if (holdEdits(id)) return;
                const tab = get().tables.find((t) => t.id === id);
                const connection = useConnections.getState().connections.find((c) => c.id === tab?.connectionId);
                if (!tab || !connection || tab.runningSince !== null) return;
                const sql = selectSql(connection.kind, tab.schema, tab.table, tab.where, tab.sort, tab.filters, tab.limit);
                // Stopped: the rows (and the staged edits that name them) stay as they were
                const outcome = await track(
                    id,
                    (patch) => updateTable(id, patch),
                    (runId) => execute(tab.connectionId, sql, tab.database, runId, tab.limit > ROW_CAP),
                );
                // New rows: an undo step could name rows that aren't there any more
                if (outcome) updateTable(id, { runningSince: null, ...idle, outcome, undo: [], redo: [] });
            };

            return {
                // Nothing open until the user opens something: the workspace shows its empty screen
                queries: [],
                currentQuery: '',
                tables: [],
                graphs: [],
                tabOrder: [],
                activeTab: '',
                hasSelection: false,
                readSelection: () => '',
                messages: [],
                fileError: null,
                setFileError: (fileError) => set({ fileError }),
                openQuery: (input) => {
                    // A connection given without a database runs in its own, never in another's pick
                    const from = input.connectionId === undefined ? newTabTarget() : { connectionId: input.connectionId, database: null };
                    const title = input.title ?? nextTitle(get().queries);
                    const tab = {
                        ...queryTab(title),
                        sql: input.sql,
                        saved: input.sql,
                        filePath: input.filePath ?? null,
                        connectionId: from.connectionId,
                        database: input.database === undefined ? from.database : input.database,
                    };
                    set((s) => ({ queries: [...s.queries, tab], currentQuery: tab.id, activeTab: tab.id }));
                    return tab.id;
                },
                markFileSaved: (workspace, id, filePath, savedSql, title) =>
                    set((s) => {
                        const update = (queries: QueryTab[]) =>
                            queries.map((q) => (q.id === id ? { ...q, filePath, saved: savedSql, ...(title ? { title } : {}) } : q));
                        if (useUi.getState().workspace === workspace) return { queries: update(s.queries) };
                        const parked = s.parked[workspace];
                        return parked ? { parked: { ...s.parked, [workspace]: { ...parked, queries: update(parked.queries) } } } : {};
                    }),
                setSql: (sql) => updateQuery(get().currentQuery, { sql }),
                setHasSelection: (hasSelection) => set({ hasSelection }),
                setReadSelection: (readSelection) => set({ readSelection }),
                setConnectionId: (connectionId) => updateQuery(get().currentQuery, { connectionId, database: null }),
                // Pins the connection it's for too: a tab still following "the newest connection" would
                // otherwise drop the pick, since a pick only counts for the tab's own connection
                setDatabase: (database) => {
                    const tab = currentQuery(get());
                    const connection = activeConnection(useConnections.getState().connections, tab.connectionId);
                    updateQuery(tab.id, { database, connectionId: connection?.id ?? tab.connectionId });
                },

                run: async (sql) => {
                    const s = get();
                    if (s.tables.some((t) => t.id === s.activeTab)) return loadTable(s.activeTab);

                    const { tab, connection, text: selected } = target();
                    const text = sql === undefined ? selected : sql.trim();
                    if (tab.runningSince !== null || !connection || !text) return;
                    const ui = useUi.getState();
                    const workspaceId = ui.workspace;
                    if (ui.resultsTab === 'plan') ui.setResultsTab('results');

                    // By id: the user may switch tabs while it runs, the result still lands in this one
                    const startedAt = Date.now();
                    const run = { connectionId: connection.id, database: activeDatabase(connection, tab), sql: text };
                    const outcome = await track(
                        tab.id,
                        (patch) => updateQuery(tab.id, patch),
                        (runId) => executeScript(run.connectionId, run.sql, run.database, runId),
                        startedAt,
                    );
                    // Stopped: the results before it stay, and it isn't history's "failed"
                    if (!outcome) return;
                    try {
                        useHistory.getState().addEntry(
                            outcome.ok
                                ? {
                                      sql: run.sql,
                                      connectionId: run.connectionId,
                                      connectionLabel: connection.label,
                                      workspaceId,
                                      database: run.database,
                                      durationMs: Date.now() - startedAt,
                                      rows: outcome.output.columns.length && !outcome.output.capped ? outcome.output.rowsAffected : null,
                                      rowsAffected: outcome.output.columns.length ? null : outcome.output.rowsAffected,
                                      status: 'success',
                                  }
                                : {
                                      sql: run.sql,
                                      connectionId: run.connectionId,
                                      connectionLabel: connection.label,
                                      workspaceId,
                                      database: run.database,
                                      durationMs: Date.now() - startedAt,
                                      rows: null,
                                      rowsAffected: null,
                                      status: 'failure',
                                      failureMessage: outcome.error,
                                  },
                        );
                    } catch (error) {
                        log(false, `Query ran, but its history could not be saved: ${errorMessage(error)}`);
                    }
                    if (outcome.ok) markAccepted(run.sql);
                    updateQuery(tab.id, { runningSince: null, ...idle, last: outcome, lastRun: run, serverSort: null });
                    void countCapped(tab.id, run, outcome, updateQuery);
                },

                sortResult: async (sort) => {
                    const tab = currentQuery(get());
                    const { lastRun: run, last } = tab;
                    if (!run || !last?.ok || tab.runningSince !== null || !rerunnable(run.sql)) return false;
                    // Keeps "Load all rows": a result longer than the cap had them all
                    const sql = sortedSql(run.sql, last.output.columns, sort);
                    const outcome = await track(
                        tab.id,
                        (patch) => updateQuery(tab.id, patch),
                        (runId) => execute(run.connectionId, sql, run.database, runId, last.output.rows.length > ROW_CAP),
                    );
                    if (!outcome) return false;
                    if (!outcome.ok) {
                        log(false, 'Sorted only the loaded rows: the database couldn’t sort the whole result (its error is above).');
                        updateQuery(tab.id, { runningSince: null, ...idle });
                        return false;
                    }
                    updateQuery(tab.id, { runningSince: null, ...idle, last: outcome, serverSort: sort });
                    return true;
                },

                explain: async (analyze = false) => {
                    // A table tab has no editor, so nothing to explain
                    if (get().tables.some((t) => t.id === get().activeTab)) return;
                    const { tab, connection, text } = target();
                    useUi.getState().setResultsTab('plan');
                    if (tab.plan?.runningSince != null || !connection || !text) return;
                    await runExplain(tab.id, tab.plan, connection.id, text, activeDatabase(connection, tab), analyze, '', (plan) =>
                        updateQuery(tab.id, { plan }),
                    );
                },

                loadAllRows: async (at = 0) => {
                    const tab = currentQuery(get());
                    const { lastRun: run, last } = tab;
                    if (!run || !last || tab.runningSince !== null) return;
                    const sets = resultSets(last);
                    const sql = resultStatements(run, sets.length)[at];
                    const set = sets[at];
                    if (!sql || !set || !rerunnable(sql)) return;
                    // A database sort only exists for a single result
                    const columns = set.ok ? set.output.columns : [];
                    const outcome = await track(
                        tab.id,
                        (patch) => updateQuery(tab.id, patch),
                        (runId) =>
                            execute(run.connectionId, sortedSql(sql, columns, sets.length > 1 ? null : tab.serverSort), run.database, runId, true),
                    );
                    if (!outcome) return;
                    // One of several: only its set changes, and a failure (logged in Messages) leaves them all as they were
                    let next = outcome;
                    if (sets.length > 1) {
                        if (!outcome.ok) next = last;
                        else next = updateSet(last, at, toResultSet(outcome.output));
                    }
                    updateQuery(tab.id, { runningSince: null, ...idle, last: next });
                },

                save: (id = get().currentQuery) => {
                    const tab = get().queries.find((q) => q.id === id);
                    if (tab && (tab.filePath !== null || isSavingSqlFile(id))) void saveSqlFile(id);
                    else if (tab) updateQuery(id, { saved: tab.sql });
                },

                renameQuery: (id, title) => {
                    if (title.trim()) updateQuery(id, { title: title.trim() });
                },

                duplicateQuery: (id) => {
                    const source = get().queries.find((q) => q.id === id);
                    if (!source) return;
                    const copy = { ...queryTab(`${source.title} copy`, source), sql: source.sql };
                    set((s) => {
                        const queries = [...s.queries];
                        queries.splice(queries.indexOf(source) + 1, 0, copy);
                        return { queries, currentQuery: copy.id, activeTab: copy.id };
                    });
                },

                newQuery: () => {
                    const tab = queryTab(nextTitle(get().queries), newTabTarget());
                    set((s) => ({ queries: [...s.queries, tab], currentQuery: tab.id, activeTab: tab.id }));
                },

                openTable: async (connectionId, database, schema, table, filters, show = true) => {
                    const id = tableKey({ connectionId, database, schema, table });
                    if (!get().tables.some((t) => t.id === id)) {
                        const tab = newTableTab({ connectionId, database, schema, table });
                        set((s) => ({ tables: [...s.tables, tab] }));
                    }
                    if (filters && !holdEdits(id)) updateTable(id, { filters, where: '' });
                    if (show) set({ activeTab: id });
                    await loadTable(id);
                },

                openGraph: (connectionId, database, schema, table) => {
                    const id = graphKey({ connectionId, database, schema, table });
                    if (!get().graphs.some((g) => g.id === id))
                        set((s) => ({ graphs: [...s.graphs, { id, connectionId, database, schema, table, expanded: table ? [table] : [] }] }));
                    set({ activeTab: id });
                },
                expandGraph: (id, table) =>
                    set((s) => ({
                        graphs: s.graphs.map((g) => (g.id === id && !g.expanded.includes(table) ? { ...g, expanded: [...g.expanded, table] } : g)),
                    })),

                queryTable: async (id, change) => {
                    if (holdEdits(id)) return;
                    updateTable(id, change);
                    await loadTable(id);
                },

                // Nothing new (e.g. NULL set on NULLs) touches no row: no empty undo step
                stageEdits: (id, cells) =>
                    changeEdits(id, (edits) =>
                        cells.flatMap((cell) => {
                            const key = rowKey(cell.pk);
                            const before = edits[key]?.changes[cell.column]?.to;
                            if (cell.to === (before === undefined ? cell.from : before)) return [];
                            setCell(edits, cell);
                            return [key];
                        }),
                    ),
                undoEdits: (id, redo = false) => {
                    const tab = get().tables.find((t) => t.id === id);
                    const [take, give] = redo ? (['redo', 'undo'] as const) : (['undo', 'redo'] as const);
                    const steps = tab?.[take];
                    if (!tab || !steps?.length) return;
                    const step = steps[steps.length - 1];
                    const edits = { ...tab.edits };
                    for (const { key, before, after } of step) {
                        const row = redo ? after : before;
                        if (row) edits[key] = row;
                        else delete edits[key];
                    }
                    updateTable(id, { edits, [take]: steps.slice(0, -1), [give]: [...tab[give], step], editsError: null });
                },
                // Undoable from the grid like any other step
                discardEdits: (id) =>
                    changeEdits(id, (edits) => {
                        const keys = Object.keys(edits);
                        for (const k of keys) delete edits[k];
                        return keys;
                    }),
                addRows: (id, rows) => {
                    let first: string | undefined;
                    changeEdits(id, (edits) =>
                        rows.map((row) => {
                            const pk: RowEdit['pk'] = [['', crypto.randomUUID()]];
                            const changes = Object.fromEntries(Object.entries(row).map(([c, to]) => [c, { from: null, to }]));
                            const key = rowKey(pk);
                            first ??= key;
                            edits[key] = { pk, changes, op: 'insert' };
                            return key;
                        }),
                    );
                    // The grid scrolls to the first new row
                    if (first) updateTable(id, { focus: { row: first, column: '' } });
                },
                deleteRows: (id, pks, restore = false) =>
                    changeEdits(id, (edits) =>
                        pks.flatMap((pk) => {
                            const key = rowKey(pk);
                            const row = edits[key];
                            // A new row is just dropped; restoring keeps the row's cell changes
                            if (row?.op === 'insert' || (restore && row?.op === 'delete' && !Object.keys(row.changes).length)) delete edits[key];
                            else if (restore && row?.op === 'delete') edits[key] = { pk, changes: row.changes };
                            else if (!restore && !row?.op) edits[key] = { pk, changes: row?.changes ?? {}, op: 'delete' };
                            else return [];
                            return [key];
                        }),
                    ),
                revertRow: (id, key) =>
                    changeEdits(id, (edits) => {
                        if (!(key in edits)) return [];
                        delete edits[key];
                        return [key];
                    }),
                focusCell: (id, focus) => {
                    updateTable(id, { focus });
                    get().setActiveTab(id);
                },
                saveEdits: async (id) => {
                    const tab = get().tables.find((t) => t.id === id);
                    const kind = useConnections.getState().connections.find((c) => c.id === tab?.connectionId)?.kind;
                    if (!tab || tab.saving || !tab.outcome?.ok) return false;
                    if (!kind) {
                        updateTable(id, { editsError: 'This connection is closed. Reconnect to save.' });
                        useUi.getState().setChangesOpen(true);
                        return false;
                    }
                    const n = editCount(tab);
                    const statements = editStatements(kind, tab.schema, tab.table, tab.outcome.output.columns, Object.values(tab.edits));
                    updateTable(id, { saving: true, editsError: null });
                    try {
                        await commands.applyEdits(tab.connectionId, tab.database, statements);
                    } catch (error) {
                        const message = errorMessage(error);
                        log(false, message);
                        updateTable(id, { saving: false, editsError: message });
                        useUi.getState().setChangesOpen(true);
                        return false;
                    }
                    log(true, `Saved ${n === 1 ? '1 change' : `${n.toLocaleString()} changes`} to ${tab.schema}.${tab.table}`);
                    updateTable(id, { saving: false, edits: {}, undo: [], redo: [] });
                    // Query results read from this table show the saved values too (their edits were staged here)
                    for (const q of get().queries) {
                        const run = q.lastRun;
                        const from = run && run.connectionId === tab.connectionId && sourceTable(run.sql, kind, run.database);
                        if (run && from && tableKey({ connectionId: run.connectionId, ...from }) === id && q.runningSince === null)
                            void execute(run.connectionId, run.sql, run.database).then((last) => updateQuery(q.id, { last }));
                    }
                    await loadTable(id);
                    return true;
                },

                closing: [],
                requestClose: (ids) => {
                    const { queries, tables } = get();
                    if ([...queries, ...tables].some((t) => ids.includes(t.id) && isDirty(t))) set({ closing: ids });
                    else ids.forEach(get().closeTab);
                },
                finishClose: async (saveFirst) => {
                    const { closing, workspaceRevision } = get();
                    set({ closing: [] });
                    if (saveFirst === null) return;
                    for (const id of closing) {
                        if (get().workspaceRevision !== workspaceRevision) return;
                        const query = get().queries.find((q) => q.id === id);
                        const table = get().tables.find((t) => t.id === id);
                        if (saveFirst && query && isDirty(query)) {
                            if (query.filePath !== null || isSavingSqlFile(id)) {
                                if (!(await saveSqlFile(id))) return;
                            } else get().save(id);
                        }
                        if (saveFirst && table && isDirty(table) && !(await get().saveEdits(id))) {
                            if (get().workspaceRevision === workspaceRevision) set({ activeTab: id });
                            return;
                        }
                        if (get().workspaceRevision !== workspaceRevision) return;
                        const current = [...get().queries, ...get().tables].find((t) => t.id === id);
                        if (saveFirst && current && isDirty(current)) return;
                        get().closeTab(id);
                    }
                },

                closeTab: (id) => {
                    // Its query stops on the server too, not just on screen
                    runs.stop(id);
                    runs.stop(exportKey(id));
                    set((s) => {
                        const order = tabIds(s);
                        const queries = s.queries.filter((q) => q.id !== id);
                        const tables = s.tables.filter((t) => t.id !== id);
                        const graphs = s.graphs.filter((g) => g.id !== id);
                        const left = order.filter((t) => t !== id);
                        // Closing the shown tab shows the one that slides into its place, else the one before it
                        const i = order.indexOf(id);
                        // Nothing left: '' shows the empty screen
                        const activeTab = s.activeTab !== id ? s.activeTab : (left[Math.min(i, left.length - 1)] ?? '');
                        const at = s.queries.findIndex((q) => q.id === id);
                        const current = queries.some((q) => q.id === s.currentQuery)
                            ? s.currentQuery
                            : (queries[Math.min(at, queries.length - 1)]?.id ?? '');
                        return {
                            queries,
                            tables,
                            graphs,
                            tabOrder: left,
                            activeTab,
                            currentQuery: queries.some((q) => q.id === activeTab) ? activeTab : current,
                        };
                    });
                },

                retarget: (connectionId, database, schema) => {
                    const gone = (t: TableTab | GraphTab) => within(t, connectionId, database, schema);
                    const move = (q: QueryTab): QueryTab => {
                        if (schema !== undefined || q.connectionId !== connectionId) return q;
                        // What produced the last result can't be run again there
                        const lastRun = q.lastRun?.database === database ? null : q.lastRun;
                        // Its database is gone: it asks for a new place to run, rather than move to another one
                        return q.database === database ? { ...q, connectionId: null, database: null, lastRun } : { ...q, lastRun };
                    };
                    for (const t of [...get().tables, ...get().graphs]) if (gone(t)) get().closeTab(t.id);
                    set((s) => ({
                        queries: s.queries.map(move),
                        parked: Object.fromEntries(
                            Object.entries(s.parked).map(([id, p]) => {
                                const queries = p.queries.map(move);
                                const tables = p.tables.filter((t) => !gone(t));
                                const graphs = p.graphs.filter((g) => !gone(g));
                                const kept = [...queries, ...tables, ...graphs].some((t) => t.id === p.activeTab);
                                return [id, { ...p, queries, tables, graphs, activeTab: kept ? p.activeTab : p.currentQuery }];
                            }),
                        ),
                    }));
                    const shown = useUi.getState().inspected;
                    if (shown && within(shown, connectionId, database, schema)) useUi.setState({ inspected: null });
                },

                explainTable: async (id, analyze = false) => {
                    const tab = get().tables.find((t) => t.id === id);
                    const connection = useConnections.getState().connections.find((c) => c.id === tab?.connectionId);
                    if (!tab || !connection || tab.plan?.runningSince != null) return;
                    const sql = selectSql(connection.kind, tab.schema, tab.table, tab.where, tab.sort, tab.filters, tab.limit);
                    await runExplain(id, tab.plan, connection.id, sql, tab.database, analyze, ` ${tab.schema}.${tab.table}`, (plan) =>
                        updateTable(id, { plan }),
                    );
                },
                moveTab: (id, to) => set((s) => ({ tabOrder: moveId(tabIds(s), id, to) })),
                parked: {},
                workspaceRevision: 0,
                switchWorkspace: (id) => {
                    const from = useUi.getState().workspace;
                    if (id === from) return;
                    const s = get();
                    const { [id]: next = NO_TABS, ...rest } = s.parked;
                    // shortcut: a query still running when its workspace is parked drops its result; keep
                    // per-workspace tab state in the tab itself if that matters
                    // The UI store first, so persisting this change records the new workspace
                    useUi.setState({ workspace: id, inspected: null });
                    set({
                        ...next,
                        closing: [],
                        workspaceRevision: s.workspaceRevision + 1,
                        parked: {
                            ...rest,
                            [from]: {
                                queries: s.queries,
                                tables: s.tables,
                                graphs: s.graphs,
                                tabOrder: tabIds(s),
                                currentQuery: s.currentQuery,
                                activeTab: s.activeTab,
                            },
                        },
                    });
                },
                dropWorkspace: (id) =>
                    set((s) => {
                        const { [id]: dropped, ...rest } = s.parked;
                        if (dropped) for (const t of tabIds(dropped)) runs.stop(t);
                        return { parked: rest };
                    }),

                stop: (id = get().activeTab) => {
                    const tab = get().queries.find((q) => q.id === id) ?? get().tables.find((t) => t.id === id);
                    // Nothing running, or it just ended: nothing to stop
                    if (!tab || !runs.running(id) || runs.stopping(id)) return;
                    runs.stop(id);
                    // Nothing changed in the tab itself: touch it so what shows "Stopping…" reads again
                    if ('sql' in tab) updateQuery(id, {});
                    else updateTable(id, {});
                },

                setActiveTab: (activeTab) =>
                    set((s) => ({ activeTab, currentQuery: s.queries.some((q) => q.id === activeTab) ? activeTab : s.currentQuery })),
            };
        },
        {
            name: 'qc-query',
            version: 2,
            // Only saved SQL survives a restart, and only tabs saved at least once; unsaved edits, results,
            // table tabs and connections end with the app
            partialize: (s): Saved => ({
                queries: savedTabs(s),
                currentQuery: s.currentQuery,
                workspace: useUi.getState().workspace,
                parked: savedParked(s.parked),
            }),
            merge: (saved, current) => {
                const { queries, currentQuery: id, workspace, parked } = (saved ?? {}) as Partial<Saved>;
                // These tabs are this workspace's: the UI store, restored apart, must show the same one
                if (workspace) useUi.setState({ workspace });
                return {
                    ...current,
                    ...restoreTabs(queries, id),
                    parked: Object.fromEntries(Object.entries(parked ?? {}).map(([w, p]) => [w, restoreTabs(p.queries, p.currentQuery)])),
                };
            },
            // Version 0 kept one draft, version 1 every tab's draft: both count as saved, so nothing is lost on upgrade
            migrate: (old, version) => {
                if (version === 0) {
                    const first = { ...queryTab('Query 1'), saved: (old as { sql?: string }).sql ?? '' };
                    return { queries: [first], currentQuery: first.id };
                }
                if (version === 1) {
                    const v1 = old as { queries: (Omit<Saved['queries'][number], 'saved'> & { sql: string })[]; currentQuery: string };
                    return { ...v1, queries: v1.queries.map(({ sql, ...q }) => ({ ...q, saved: sql })) };
                }
                return old as Saved;
            },
            storage: createJSONStorage(() => debouncedLocalStorage),
        },
    ),
);

// A new tab takes its place at the end of the strip for good, whatever kind opens after it
useQuery.subscribe((s, prev) => {
    if (s.queries === prev.queries && s.tables === prev.tables && s.graphs === prev.graphs) return;
    const ids = tabIds(s);
    if (ids.length !== s.tabOrder.length || ids.some((id, i) => id !== s.tabOrder[i])) useQuery.setState({ tabOrder: ids });
});

// The top bar and explorer follow the tab on show, and its connection picker. Switching workspaces
// swaps the tabs too, where what the workspace last showed wins
useQuery.subscribe((s, prev) => {
    if (s.workspaceRevision !== prev.workspaceRevision) return;
    const next = tabTarget(s);
    if (!next || !inShownWorkspace(next.savedId)) return;
    const before = tabTarget(prev);
    if (s.activeTab === prev.activeTab && before?.savedId === next.savedId && before.database === next.database) return;
    useUi.getState().show(next.savedId, next.database);
});

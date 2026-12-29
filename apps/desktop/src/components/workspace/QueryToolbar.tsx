import { useMemo, useRef, type PointerEvent } from 'react';
import { InspectorIcon, RunIcon } from '@/lib/icons';
import { formatEditor, formatShortcut } from '@/lib/format-editor';
import { Button } from '@/components/ui/button';
import { SearchSelect } from '@/components/ui/search-select';
import { StatusDot } from '@/components/shell/StatusDot';
import { useConnections } from '@/stores/connections';
import { activeConnection, activeDatabase, currentQuery, rerunnable, runs, useQuery } from '@/stores/query';
import { useInWorkspace, useUi } from '@/stores/ui';
import { engineName, hasDatabases } from '@/lib/engines';
import { explainAnalyzeShortcut, explainShortcut, runShortcut, stopShortcut } from '@/lib/utils';
import { motion, useSpring2 } from '@/lib/spring';

/** Whether the tab's own connection is open: without it there is nothing to run on, and no other
 * connection stands in */
function useCanRun() {
    const connectionId = useQuery((s) => currentQuery(s).connectionId);
    return useConnections((s) => !!activeConnection(s.connections, connectionId));
}

function ConnectionPicker() {
    const inWorkspace = useInWorkspace();
    const connections = useConnections((s) => s.connections);
    const connectionId = useQuery((s) => currentQuery(s).connectionId);
    const setConnectionId = useQuery((s) => s.setConnectionId);
    const active = activeConnection(connections, connectionId);
    // The tab's connection by name even while it's closed
    const pinned = useConnections((s) => s.saved.find((c) => c.id === connectionId)?.label);
    const options = connections.filter((c) => c === active || inWorkspace(c.savedId));
    const placeholder = pinned ? `${pinned} · not connected` : options.length ? 'Choose connection' : 'No connection';

    return (
        <SearchSelect
            value={active?.id ?? ''}
            onValueChange={setConnectionId}
            disabled={!options.length}
            aria-label="Connection to run on"
            title={active?.label ?? placeholder}
            className="w-56 min-w-24"
            leading={<StatusDot state={active ? 'open' : 'closed'} />}
            placeholder={placeholder}
            heading="Run on"
            options={options.map((c) => ({ value: c.id, label: c.label, hint: engineName[c.kind] }))}
        />
    );
}

/**
 * MySQL switches with USE; Postgres switches only with "Show all databases" on (each database gets
 * its own pool); SQLite has one. A picker that can't switch shows its database disabled, so the
 * toolbar keeps its layout when switching connections
 */
function DatabasePicker() {
    const connections = useConnections((s) => s.connections);
    const connectionId = useQuery((s) => currentQuery(s).connectionId);
    const picked = useQuery((s) => currentQuery(s).database);
    const setDatabase = useQuery((s) => s.setDatabase);
    const active = activeConnection(connections, connectionId);
    if (!active) return null;
    const { switchable } = active;
    const database = activeDatabase(active, { connectionId, database: picked }) || undefined;

    return (
        <SearchSelect
            value={database ?? ''}
            onValueChange={setDatabase}
            disabled={!switchable}
            aria-label="Database to run in"
            title={
                switchable
                    ? database
                    : hasDatabases(active.kind)
                      ? 'Turn on “Show all databases” for this connection to switch'
                      : `${engineName[active.kind]} has one database`
            }
            className="w-40 min-w-20"
            placeholder={switchable ? 'No database' : (database ?? 'Default database')}
            heading="Database"
            options={switchable ? active.databases.map((name) => ({ value: name, label: name })) : []}
        />
    );
}

/** Explain, and Explain analyze, which runs the query, so only for one read statement. Secondary toolbar
 * actions, in words */
function ExplainActions() {
    const explain = useQuery((s) => s.explain);
    const busy = useQuery((s) => currentQuery(s).plan?.runningSince != null);
    const hasSql = useQuery((s) => /\S/.test(currentQuery(s).sql));
    const connected = useCanRun();
    // shortcut: re-checked on edits, not on selection moves, so a stale answer is possible; the backend refuses writes either way
    const sql = useQuery((s) => currentQuery(s).sql);
    const hasSelection = useQuery((s) => s.hasSelection);
    const readOnly = useMemo(() => rerunnable((hasSelection && useQuery.getState().readSelection()) || sql), [sql, hasSelection]);
    const disabled = busy || !hasSql || !connected;
    const analyzeTitle = readOnly
        ? `Explain analyze: runs the query for real timings and row counts (${explainAnalyzeShortcut})`
        : 'Explain analyze runs the query, so it only works on a single read statement (SELECT, WITH…)';
    return (
        <>
            <Button
                variant="ghost"
                onClick={(e) => void explain(e.shiftKey && readOnly)}
                disabled={disabled}
                aria-label="Explain"
                title={`Show how the database would run the query, without running it (${explainShortcut})`}
            >
                Explain
            </Button>
            {/* Disabled buttons ignore hover, so the reason sits on a wrapper */}
            <span title={analyzeTitle} className="inline-flex">
                <Button variant="ghost" onClick={() => void explain(true)} disabled={disabled || !readOnly} aria-label="Explain analyze">
                    Analyze
                </Button>
            </span>
        </>
    );
}

function InspectorToggle() {
    // The Changes panel holds the inspector's place while open
    const inspectorOpen = useUi((s) => s.inspectorOpen && !s.changesOpen);
    const toggleInspector = useUi((s) => s.toggleInspector);
    const label = inspectorOpen ? 'Hide inspector' : 'Show inspector';
    return (
        <Button
            variant="ghost"
            size="icon"
            onClick={toggleInspector}
            aria-label={label}
            aria-pressed={inspectorOpen}
            title={label}
            className="text-fg3"
        >
            <InspectorIcon className="size-4" aria-hidden />
        </Button>
    );
}

/** Drifts the Run button up to 4px toward the pointer and springs it back when the pointer leaves */
function useMagnetic() {
    const button = useRef<HTMLButtonElement>(null);
    const [looseX, looseY] = useSpring2(
        (x, y) => {
            if (button.current) button.current.style.transform = `translate(${x}px, ${y}px)`;
        },
        { variant: 'magnetic' },
    );
    const pull = (e: PointerEvent<HTMLElement>) => {
        const el = button.current;
        if (!el || el.disabled || motion() === 'off') return;
        const r = el.getBoundingClientRect();
        const clamp = (n: number) => Math.max(-4, Math.min(4, n));
        looseX(clamp((e.clientX - (r.left + r.width / 2)) * 0.18));
        looseY(clamp((e.clientY - (r.top + r.height / 2)) * 0.28));
    };
    const release = () => {
        looseX(0);
        looseY(0);
    };
    return { button, pull, release };
}

/** Stops what a tab is running; reads "Stopping…" until the server has answered */
export function StopButton({ tab, disabled }: { tab: string; disabled?: boolean }) {
    const stop = useQuery((s) => s.stop);
    const stopping = useQuery(() => runs.stopping(tab));
    return (
        <Button variant="ghost" onClick={() => stop(tab)} disabled={disabled || stopping} title={stopShortcut}>
            {stopping ? 'Stopping…' : 'Stop'}
        </Button>
    );
}

export function QueryToolbar() {
    const magnet = useMagnetic();
    const running = useQuery((s) => currentQuery(s).runningSince !== null || currentQuery(s).plan?.runningSince != null);
    const hasSelection = useQuery((s) => s.hasSelection);
    const hasSql = useQuery((s) => /\S/.test(currentQuery(s).sql));
    const connected = useCanRun();
    const run = useQuery((s) => s.run);
    const tabId = useQuery((s) => currentQuery(s).id);

    return (
        // On a narrow window the pickers shrink and then wrap, so the toolbar never widens its panel
        <div className="flex min-h-10 flex-none flex-wrap items-center gap-x-1.5 px-2.5 py-1">
            {/* The padding widens the area that pulls the button, without moving the layout */}
            <div className="-m-1.5 p-1.5" onPointerMove={magnet.pull} onPointerLeave={magnet.release}>
                <Button ref={magnet.button} onClick={() => void run()} disabled={running || !hasSql || !connected} title={runShortcut}>
                    <RunIcon aria-hidden /> {hasSelection ? 'Run selection' : 'Run'}
                </Button>
            </div>
            <StopButton tab={tabId} disabled={!running} />
            <ExplainActions />
            <Button
                variant="ghost"
                onClick={() => void formatEditor()}
                disabled={!hasSql}
                aria-label="Format"
                title={`Format the query, or just the selection (${formatShortcut})`}
            >
                Format
            </Button>
            {/* The pickers give way before the row wraps */}
            <div className="ml-auto flex min-w-0 flex-1 basis-52 items-center justify-end gap-1.5">
                <ConnectionPicker />
                <DatabasePicker />
                <InspectorToggle />
            </div>
        </div>
    );
}

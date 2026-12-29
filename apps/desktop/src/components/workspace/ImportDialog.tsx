import { memo, useEffect, useId, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { commands, events, type ImportChecked, type ImportHint, type ImportInspection, type NullKind } from '@/bindings';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Group, GroupRow } from '@/components/ui/group';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/loading';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ProblemIcon, WarningIcon } from '@/lib/icons';
import {
    BIG_IMPORT_ROWS,
    NULL_CHOICES,
    doubled,
    estimateRows,
    importBlocker,
    isRequired,
    nextMapping,
    doubledMessage,
    missingMessage,
    importable,
    missingRequired,
    nothingMapped,
    nullRule,
    nullRuleError,
    previewColumns,
    withMapping,
} from '@/lib/csv-import';
import { elapsedText, isStopped } from '@/lib/runs';
import { tableKey } from '@/lib/table-details';
import { useReturnFocus } from '@/lib/use-return-focus';
import { cn, count, formatBytes, isTauri } from '@/lib/utils';
import { errorMessage } from '@/stores/connections';
import { useImport } from '@/stores/import';
import { runs, useQuery } from '@/stores/query';
import { NullMark } from './CellEditor';

const DELIMITERS: [string, string][] = [
    [',', 'Comma'],
    [';', 'Semicolon'],
    ['\t', 'Tab'],
    ['|', 'Pipe'],
];
const QUOTES: [string, string][] = [
    ['"', 'Double quote'],
    ["'", 'Single quote'],
];
const ENCODINGS: [string, string][] = [
    ['utf-8', 'UTF-8'],
    ['utf-16le', 'UTF-16 LE'],
    ['utf-16be', 'UTF-16 BE'],
    ['windows-1252', 'Windows-1252 (Western)'],
];
const SKIP = '\0skip';
const PREVIEW_ROWS = 20;
const PREVIEW_CELL = 1024;
const SHORTENED = 'Shortened in the preview; the import uses the full value';
/** A cell the preview cut: it is exactly as long as the cut leaves */
const cut = (cell: string | null | undefined) => !!cell && cell.length >= PREVIEW_CELL;
const SHOWN_PROBLEMS = 50;
const fileFilter = [{ name: 'CSV and text files', extensions: ['csv', 'tsv', 'txt'] }];

/** The one CSV import dialog for the window, opened from the explorer's table menu and a table tab's toolbar */
export function ImportDialog() {
    const request = useImport((s) => s.request);
    const close = useImport((s) => s.close);
    const [busy, setBusy] = useState(false);
    const returnFocus = useReturnFocus();
    return (
        // While rows are being written the dialog stays: closing it would hide Stop
        <Dialog open={request !== null} onOpenChange={(open) => !open && !busy && close()}>
            <DialogContent className="flex max-h-[calc(100%-2rem)] flex-col sm:max-w-3xl" showCloseButton={!busy} {...returnFocus}>
                {request && <ImportForm key={request.seq} request={request} setBusy={setBusy} />}
            </DialogContent>
        </Dialog>
    );
}

/** What the form is doing: a run carries its id, and a finished import its result */
type Phase = { kind: 'idle' } | { kind: 'checking' | 'importing'; runId: string } | { kind: 'done'; text: string };

function ImportForm({
    request,
    setBusy,
}: {
    request: NonNullable<ReturnType<typeof useImport.getState>['request']>;
    setBusy: (busy: boolean) => void;
}) {
    const { seq, target } = request;
    const id = useId();
    const close = useImport((s) => s.close);
    const [path, setPath] = useState<string | null>(null);
    const [hint, setHint] = useState<ImportHint>({});
    const [inspection, setInspection] = useState<ImportInspection | null>(null);
    const [inspecting, setInspecting] = useState(false);
    const [mapping, setMapping] = useState<(string | null)[]>([]);
    const [customNull, setCustomNull] = useState('');
    const [checked, setChecked] = useState<ImportChecked | null>(null);
    const [dry, setDry] = useState<string | null>(null);
    const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
    const [stopping, setStopping] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const columnsKey = useRef('');
    const runKey = `import:${seq}`;
    const running = phase.kind === 'checking' || phase.kind === 'importing';
    const name = `${target.schema}.${target.table}`;

    // Gives the run back, and the dialog its close, if it goes away mid-run
    useEffect(
        () => () => {
            runs.stop(runKey);
            setBusy(false);
        },
        [runKey, setBusy],
    );

    // Looks at the file again whenever it or an option changes; what was matched by hand stays while the file's columns do
    useEffect(() => {
        if (!path) return;
        let stale = false;
        setInspecting(true);
        const timer = setTimeout(async () => {
            try {
                const next = await commands.importInspect({ target, path, hint });
                if (stale) return;
                const key = next.fileColumns.join('\0');
                // Decided now: the updater below runs later, when the key has already moved on
                const sameFile = key === columnsKey.current;
                columnsKey.current = key;
                setMapping((prev) => nextMapping(next.columns, prev, next.mapping, sameFile));
                setInspection(next);
                setError(null);
            } catch (e) {
                if (!stale) {
                    setInspection(null);
                    setError(errorMessage(e));
                }
            } finally {
                if (!stale) setInspecting(false);
            }
        }, 200);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [path, hint, target]);

    // The local check of the first rows, again whenever the matching or the format changes
    const twice = doubled(mapping);
    const checkable = !!inspection && !!path && !nothingMapped(mapping) && twice.length === 0;
    useEffect(() => {
        setDry(null);
        setChecked(null);
        if (!checkable || !inspection || !path) return;
        let stale = false;
        const timer = setTimeout(() => {
            commands.importCheck({ target, path, format: inspection.format, mapping }).then(
                (c) => !stale && setChecked(c),
                (e) => !stale && setError(errorMessage(e)),
            );
        }, 150);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [checkable, inspection, path, mapping, target]);

    async function choose() {
        if (!isTauri) return setError('Importing is available in the desktop app.');
        try {
            const picked = await open({ multiple: false, filters: fileFilter });
            if (!picked) return;
            columnsKey.current = '';
            setHint({});
            setInspection(null);
            setPath(picked);
            setNotice(null);
        } catch (e) {
            setError(`Couldn’t open the file: ${errorMessage(e)}`);
        }
    }

    const format = inspection?.format;
    const change = (patch: ImportHint) => setHint((h) => ({ ...h, ...patch }));
    const blocker = inspection ? importBlocker(inspection.columns, mapping, checked?.blockingTotal ?? 0) : undefined;
    const customError = hint.null?.kind === 'custom' ? nullRuleError(hint.null) : undefined;
    const rows = inspection ? estimateRows(inspection.fileBytes, inspection.firstRows) : null;
    const big = rows !== null && rows > BIG_IMPORT_ROWS;

    async function run(dryRun: boolean) {
        if (!inspection || !path) return;
        const runId = runs.start(runKey);
        setPhase({ kind: dryRun ? 'checking' : 'importing', runId });
        setBusy(true);
        setError(null);
        setNotice(null);
        setStopping(false);
        let next: Phase = { kind: 'idle' };
        try {
            const done = await commands.importRun(runId, { target, path, format: inspection.format, mapping }, dryRun);
            if (dryRun) {
                setDry(`The database accepted the first ${count(done.rows, 'row')} (${elapsedText(done.elapsedMs)}). Nothing was written.`);
            } else {
                next = { kind: 'done', text: `${count(done.rows, 'row')} imported into ${name} in ${elapsedText(done.elapsedMs)}.` };
                // The table tab shows the new rows
                const tab = tableKey({ connectionId: target.id, database: target.database, schema: target.schema, table: target.table });
                if (useQuery.getState().tables.some((t) => t.id === tab)) void useQuery.getState().queryTable(tab, {});
            }
        } catch (e) {
            if (isStopped(e)) setNotice(dryRun ? 'Check stopped. Nothing was written.' : 'Stopped. Nothing was imported.');
            else setError(errorMessage(e));
        } finally {
            runs.end(runKey, runId);
            setPhase(next);
            setBusy(false);
        }
    }

    function stop() {
        // Too late once the commit has started: the run then ends as imported, and says so
        setStopping(true);
        runs.stop(runKey);
    }

    const choice = (label: string, value: string, options: [string, string][], onChange: (v: string) => void, note?: string) => {
        const listed = options.some(([v]) => v === value) ? options : [...options, [value, value] as [string, string]];
        return (
            <GroupRow label={label} hint={note}>
                <Select value={value} onValueChange={onChange} disabled={running}>
                    <SelectTrigger className="w-full">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                        {listed.map(([v, text]) => (
                            <SelectItem key={v} value={v}>
                                {text}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </GroupRow>
        );
    };
    const nullKind: NullKind = format?.null.kind ?? 'empty';
    const generated = inspection?.columns.filter((c) => c.generated).map((c) => c.name) ?? [];
    const missing = inspection ? missingRequired(inspection.columns, mapping) : [];
    const shown = inspection?.firstRows.slice(0, PREVIEW_ROWS) ?? [];
    const cols = inspection ? previewColumns(inspection.fileColumns, mapping) : [];

    return (
        <>
            <DialogHeader>
                <DialogTitle className="pr-6 wrap-anywhere">Import a CSV file into {name}</DialogTitle>
                <DialogDescription>All of the file goes in, or none of it. Nothing is written until you press Import.</DialogDescription>
            </DialogHeader>
            <div className="-m-1 flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-1" aria-busy={inspecting || running}>
                <div className="flex min-w-0 items-center gap-3">
                    <Button variant="ghost" onClick={() => void choose()} disabled={running}>
                        {path ? 'Choose another file…' : 'Choose a file…'}
                    </Button>
                    <span className="min-w-0 truncate text-xs text-fg3" title={path ?? undefined}>
                        {inspection
                            ? `${inspection.fileName} · ${formatBytes(inspection.fileBytes)}`
                            : inspecting
                              ? 'Reading the file…'
                              : 'No file chosen'}
                    </span>
                    {inspecting && <Spinner />}
                </div>

                {inspection && format && (
                    <>
                        <Group heading="How the file is read">
                            {choice('Delimiter', format.delimiter, DELIMITERS, (delimiter) => change({ delimiter }))}
                            {choice('Quote', format.quote, QUOTES, (quote) => change({ quote }))}
                            {choice(
                                'Encoding',
                                format.encoding,
                                ENCODINGS,
                                (encoding) => change({ encoding }),
                                inspection.encodingCertain ? undefined : 'A guess. Change it if accented letters look wrong in the preview.',
                            )}
                            <GroupRow label="First row is a header" wide>
                                <Switch
                                    aria-label="First row is a header"
                                    checked={format.header}
                                    onCheckedChange={(header) => change({ header })}
                                    disabled={running}
                                />
                            </GroupRow>
                            {choice(
                                'Treat as NULL',
                                nullKind,
                                NULL_CHOICES.map((c) => [c.kind, c.label]),
                                (kind) => change({ null: nullRule(kind as NullKind, customNull) }),
                            )}
                            {nullKind === 'custom' && (
                                <GroupRow label="NULL text" error={customError}>
                                    <Input
                                        value={customNull}
                                        onChange={(e) => {
                                            setCustomNull(e.target.value);
                                            change({ null: nullRule('custom', e.target.value) });
                                        }}
                                        disabled={running}
                                        spellCheck={false}
                                        autoComplete="off"
                                        placeholder="N/A…"
                                    />
                                </GroupRow>
                            )}
                        </Group>

                        <section aria-labelledby={`${id}-columns`} className="min-w-0">
                            <h3 id={`${id}-columns`} className="px-3 pb-1 text-xs text-fg3">
                                Columns
                            </h3>
                            <ul className="rounded-lg bg-fill">
                                {inspection.fileColumns.map((fileColumn, i) => {
                                    const mapped = mapping[i] ?? null;
                                    const twiceHere = mapped !== null && twice.includes(mapped);
                                    return (
                                        <li
                                            key={i}
                                            className={cn(
                                                'grid min-h-9 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-2 px-3 py-1',
                                                twiceHere && 'bg-danger-soft',
                                            )}
                                        >
                                            <span className="min-w-0 truncate" title={fileColumn}>
                                                {fileColumn}
                                            </span>
                                            <span aria-hidden className="text-fg4">
                                                →
                                            </span>
                                            <Select
                                                value={mapped ?? SKIP}
                                                onValueChange={(v) => setMapping((m) => withMapping(m, i, v === SKIP ? null : v))}
                                                disabled={running}
                                            >
                                                <SelectTrigger className="w-full" aria-label={`Column of ${target.table} for “${fileColumn}”`}>
                                                    <SelectValue />
                                                </SelectTrigger>
                                                <SelectContent position="popper">
                                                    <SelectItem value={SKIP}>Skip this column</SelectItem>
                                                    {importable(inspection.columns).map((c) => (
                                                        <SelectItem key={c.name} value={c.name}>
                                                            {c.name} · {c.typeName}
                                                            {isRequired(c) ? ' · required' : ''}
                                                        </SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </li>
                                    );
                                })}
                            </ul>
                            {generated.length > 0 && (
                                <p className="px-3 pt-1 text-xs text-fg3">
                                    The database fills in {generated.map((g) => `“${g}”`).join(', ')}, so{' '}
                                    {generated.length === 1 ? 'it isn’t' : 'they aren’t'} offered.
                                </p>
                            )}
                            {missing.length > 0 && (
                                <p role="alert" className="px-3 pt-1 text-xs text-danger">
                                    {missingMessage(missing)}
                                </p>
                            )}
                            {twice.length > 0 && (
                                <p role="alert" className="px-3 pt-1 text-xs text-danger">
                                    {doubledMessage(twice)}
                                </p>
                            )}
                        </section>

                        <section aria-labelledby={`${id}-preview`} className="min-w-0">
                            <h3 id={`${id}-preview`} className="px-3 pb-1 text-xs text-fg3">
                                Preview, as it will be sent
                            </h3>
                            {cols.length === 0 ? (
                                <p className="px-3 text-xs text-fg3">Match a column of the file to see its rows here.</p>
                            ) : (
                                <div
                                    className="max-h-56 overflow-auto overscroll-contain rounded-lg border border-border-soft font-data text-[13px]"
                                    tabIndex={0}
                                    aria-label="Preview rows"
                                    translate="no"
                                >
                                    <table className="w-max min-w-full border-collapse">
                                        <thead className="sticky top-0 bg-panel text-left text-xs text-fg3">
                                            <tr>
                                                <th scope="col" className="px-2 py-1 text-right font-normal tabular-nums">
                                                    Line
                                                </th>
                                                {cols.map((c) => (
                                                    <th key={c.from} scope="col" className="px-2 py-1 font-medium whitespace-nowrap">
                                                        {c.to}
                                                    </th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {shown.map((row) => (
                                                <tr key={row.line} className="border-t border-border-soft">
                                                    <td className="px-2 py-1 text-right text-fg4 tabular-nums">{row.line}</td>
                                                    {cols.map((c) => (
                                                        <PreviewCell key={c.from} cell={row.cells[c.from]} truncated={row.truncated} />
                                                    ))}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                            {inspection.raggedRows > 0 && (
                                <p className="px-3 pt-1 text-xs text-fg3">
                                    {count(inspection.raggedRows, 'row')} in the preview {inspection.raggedRows === 1 ? 'has' : 'have'} a different
                                    number of cells than the first.
                                </p>
                            )}
                        </section>

                        {checked && checked.problemsTotal > 0 && (
                            <section aria-labelledby={`${id}-problems`} className="min-w-0">
                                <h3 id={`${id}-problems`} role="status" className="px-3 pb-1 text-xs text-fg3">
                                    {count(checked.problemsTotal, 'problem')} in the first {count(checked.rows, 'row')}
                                    {checked.blockingTotal > 0
                                        ? `, ${checked.blockingTotal.toLocaleString()} that stop${checked.blockingTotal === 1 ? 's' : ''} the import`
                                        : ', none that stop the import'}
                                </h3>
                                <ul
                                    className="max-h-36 overflow-auto overscroll-contain rounded-lg bg-fill py-1 text-xs"
                                    tabIndex={0}
                                    aria-label="Problems"
                                >
                                    {checked.problems.slice(0, SHOWN_PROBLEMS).map((p, i) => (
                                        <li key={i} className="flex items-start gap-2 px-3 py-0.5">
                                            {p.blocking ? (
                                                <ProblemIcon className="mt-0.5 size-3.5 flex-none text-danger" aria-hidden />
                                            ) : (
                                                <WarningIcon className="mt-0.5 size-3.5 flex-none text-fg3" aria-hidden />
                                            )}
                                            <span className="min-w-0 wrap-anywhere">
                                                <span className="sr-only">{p.blocking ? 'Stops the import. ' : 'Warning. '}</span>
                                                Line {p.line.toLocaleString()}
                                                {p.column ? `, column “${p.column}”` : ''}: {p.message}
                                            </span>
                                        </li>
                                    ))}
                                    {checked.problems.length > SHOWN_PROBLEMS && (
                                        <li className="px-3 py-0.5 text-fg3">
                                            and {count(checked.problems.length - SHOWN_PROBLEMS, 'more problem')}
                                        </li>
                                    )}
                                </ul>
                            </section>
                        )}

                        {big && (
                            <p role="note" className="rounded-md border border-border-soft bg-fill px-3 py-2 text-xs text-fg2">
                                This is a large file, about {rows.toLocaleString()} rows. It goes in as one transaction: all or nothing, holding one
                                connection until it ends. Stop works until the commit starts.
                            </p>
                        )}
                        {(phase.kind === 'checking' || phase.kind === 'importing') && (
                            <Progress runId={phase.runId} checking={phase.kind === 'checking'} stopping={stopping} fileBytes={inspection.fileBytes} />
                        )}
                        {phase.kind !== 'done' && blocker && !running && (
                            <p className="text-xs text-fg3" id={`${id}-blocker`}>
                                {blocker}
                            </p>
                        )}
                    </>
                )}
            </div>
            {/* Outside the scrolling body, so a failure can't sit out of view at any window height */}
            {error && !running && (
                <div
                    role="alert"
                    className="flex max-h-28 flex-none gap-2 overflow-auto rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs"
                >
                    <ProblemIcon className="mt-0.5 size-3.5 flex-none text-danger" aria-hidden />
                    <p className="min-w-0 text-foreground wrap-anywhere">{error}</p>
                </div>
            )}
            {notice && (
                <p role="status" className="text-xs text-fg3">
                    {notice}
                </p>
            )}
            <DialogFooter>
                {/* Here, not in the scrolling body: the result is always in view next to the buttons */}
                {(phase.kind === 'done' || dry) && (
                    <p
                        role="status"
                        className={cn(
                            'min-w-0 self-center text-xs wrap-anywhere sm:mr-auto',
                            phase.kind === 'done' ? 'font-medium text-foreground' : 'text-fg2',
                        )}
                    >
                        {phase.kind === 'done' ? phase.text : dry}
                    </p>
                )}
                {phase.kind === 'done' ? (
                    <Button onClick={close}>Close</Button>
                ) : running ? (
                    <Button variant="ghost" onClick={stop} disabled={stopping}>
                        {stopping ? 'Stopping…' : 'Stop'}
                    </Button>
                ) : (
                    <>
                        <Button variant="ghost" onClick={close}>
                            Cancel
                        </Button>
                        <Button
                            variant="ghost"
                            disabled={!inspection || !!blocker || !!customError}
                            onClick={() => void run(true)}
                            title="Writes up to the first 10,000 rows and takes them back, so the database itself judges them"
                        >
                            Check with the database
                        </Button>
                        <Button
                            disabled={!inspection || !!blocker || !!customError}
                            onClick={() => void run(false)}
                            aria-describedby={blocker ? `${id}-blocker` : undefined}
                        >
                            Import
                        </Button>
                    </>
                )}
            </DialogFooter>
        </>
    );
}

/** One cell of the preview: NULL and empty text are marked, and a cell the preview cut says so */
const PreviewCell = memo(function PreviewCell({ cell, truncated }: { cell: string | null | undefined; truncated: boolean }) {
    const shortened = truncated && cut(cell);
    return (
        <td className="max-w-64 truncate px-2 py-1 whitespace-nowrap" title={shortened ? SHORTENED : (cell ?? undefined)}>
            {cell === undefined || cell === null ? (
                <NullMark />
            ) : cell === '' ? (
                <span className="text-fg4">empty</span>
            ) : (
                <>
                    {cell}
                    {shortened && <span className="text-fg4">…</span>}
                </>
            )}
        </td>
    );
});

/** How far the run has got. Its own component: the backend reports several times a second, and the form around it needn't redraw for that */
function Progress({ runId, checking, stopping, fileBytes }: { runId: string; checking: boolean; stopping: boolean; fileBytes: number }) {
    const [progress, setProgress] = useState({ rows: 0, bytes: 0 });
    useEffect(() => {
        let stale = false;
        const unlisten = events.importProgress.listen(({ payload }) => {
            if (!stale && payload.runId === runId) setProgress({ rows: payload.rows, bytes: payload.bytes });
        });
        return () => {
            stale = true;
            void unlisten.then((stop) => stop());
        };
    }, [runId]);
    return (
        <div className="flex flex-col gap-1" role="status">
            <div
                role="progressbar"
                aria-label={checking ? 'Checking' : 'Importing'}
                aria-valuemin={0}
                aria-valuemax={fileBytes}
                aria-valuenow={Math.min(progress.bytes, fileBytes)}
                className="h-1 overflow-hidden rounded-full bg-fill-strong"
            >
                <div
                    className="h-full bg-primary transition-[width] motion-reduce:transition-none"
                    style={{ width: `${fileBytes ? Math.min(100, (progress.bytes / fileBytes) * 100) : 0}%` }}
                />
            </div>
            <span className="text-xs text-fg3 tabular-nums">
                {stopping ? 'Stopping… ' : checking ? 'Checking: ' : 'Importing: '}
                {count(progress.rows, 'row')} · {formatBytes(progress.bytes)} of {formatBytes(fileBytes)}
            </span>
        </div>
    );
}

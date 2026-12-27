import { useMemo, useState } from 'react';
import { CheckIcon, CopyIcon, CloseIcon } from '@/lib/icons';
import { useCopy } from '@/lib/use-copy';
import type { ResultColumn } from '@/bindings';
import { cn, count } from '@/lib/utils';
import { NullMark } from './CellEditor';
import { JsonEditor, JsonView, type JsonDrafts } from './JsonEditor';
import { parseJson, PRETTY, serialize } from '@/lib/json-doc';

/** The value as a document when it is an object or array held in a text column */
function asJson(value: string) {
    const start = value.trimStart()[0];
    if (start !== '{' && start !== '[') return undefined;
    const parsed = parseJson(value);
    return parsed.ok ? parsed.root : undefined;
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'medium' });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31_536_000_000],
    ['month', 2_592_000_000],
    ['week', 604_800_000],
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
    ['second', 1000],
];

/** "Monday, 12 October 2026 at 08:47:12 · 4 weeks ago", when the driver's text parses as a date */
function readableDate(value: string) {
    // Drivers print "2026-10-12 08:47:12.123"; Date wants a T between date and time
    const date = new Date(/^\d{4}-\d{2}-\d{2} /.test(value) ? value.replace(' ', 'T') : value);
    if (Number.isNaN(date.getTime())) return undefined;
    const diff = date.getTime() - Date.now();
    const [unit, ms] = units.find(([, ms]) => Math.abs(diff) >= ms) ?? units[units.length - 1];
    return `${dateTime.format(date)} · ${relative.format(Math.round(diff / ms), unit)}`;
}

type Props = {
    column: ResultColumn;
    row: number;
    value: string | null;
    onClose: () => void;
    /** A JSON cell that can be edited: here, as in the grid */
    edit?: { nullable: boolean; drafts: JsonDrafts; onApply: (to: string | null) => void };
};

/** The selected cell's whole value, shown for what it is: JSON formatted, dates readable, long text wrapped */
export function ValuePanel({ column, row, value, onClose, edit }: Props) {
    // A JSON column has the editor, with its own views; text that holds JSON can be read formatted
    const isJson = column.kind === 'json';
    const json = useMemo(() => (value === null || isJson ? undefined : asJson(value)), [value, isJson]);
    // Cancel starts the editor over
    const [round, setRound] = useState(0);
    const [raw, setRaw] = useState(false);
    const [copied, copyText] = useCopy();
    const pretty = json && !raw ? serialize(json, PRETTY) : null;
    const date = column.kind === 'temporal' && value !== null ? readableDate(value) : undefined;
    const number = column.kind === 'number' && value !== null && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined;

    const copy = () => copyText(pretty ?? value);
    const toggle = 'h-(--control) rounded-sm px-2 text-sm hover:bg-hover hover:text-foreground aria-pressed:bg-hover aria-pressed:text-foreground';
    const icon = 'grid size-(--control) flex-none place-items-center rounded-sm text-fg3 hover:bg-hover hover:text-foreground';

    return (
        <aside
            aria-label={`Value of ${column.name}, row ${row}`}
            className={cn('flex h-full flex-none flex-col border-l border-border-soft bg-surface', isJson ? 'w-[360px]' : 'w-[340px]')}
        >
            <header className="flex h-10 flex-none items-center gap-2 pr-1.5 pl-3.5 text-xs">
                <span className="min-w-0 truncate font-medium" title={column.name}>
                    {column.name}
                </span>
                <span className="flex-none text-xs text-fg4">{column.typeName.toLowerCase()}</span>
                <span className="flex-none text-xs text-fg4">row {row.toLocaleString()}</span>
                <span className="ml-auto flex items-center gap-0.5">
                    {json !== undefined && (
                        <span role="group" aria-label="View as" className="mr-1 flex text-fg3">
                            <button aria-pressed={!raw} onClick={() => setRaw(false)} className={toggle}>
                                JSON
                            </button>
                            <button aria-pressed={raw} onClick={() => setRaw(true)} className={toggle}>
                                Raw
                            </button>
                        </span>
                    )}
                    <button
                        onClick={copy}
                        disabled={value === null}
                        aria-label="Copy value"
                        title="Copy value"
                        className={cn(icon, 'disabled:opacity-40')}
                    >
                        {copied ? <CheckIcon className="size-4 text-success" aria-hidden /> : <CopyIcon className="size-4" aria-hidden />}
                    </button>
                    <button onClick={onClose} aria-label="Close value panel" title="Close (Esc)" className={icon}>
                        <CloseIcon className="size-4" aria-hidden />
                    </button>
                </span>
            </header>

            {/* What the raw text means, when it isn't obvious from it */}
            {(date || number !== undefined || column.kind === 'binary') && value !== null && (
                <p className="flex-none px-3.5 pb-2 text-xs text-fg2">
                    {date ??
                        (number !== undefined
                            ? number.toLocaleString(undefined, { maximumFractionDigits: 20 })
                            : `${count(value.length, 'character')} as stored`)}
                </p>
            )}

            {isJson && (value !== null || edit) ? (
                <JsonEditor
                    // Another cell, or the same one with a new value, is a new document
                    key={`${row}\0${column.name}\0${value}\0${round}`}
                    value={value}
                    nullable={edit?.nullable ?? false}
                    readOnly={!edit}
                    drafts={edit?.drafts}
                    inline
                    onApply={(to) => (to === undefined ? setRound(round + 1) : edit?.onApply(to))}
                    onCancel={() => setRound(round + 1)}
                    className="flex-1 px-2"
                />
            ) : (
                <div className="min-h-0 flex-1 overflow-auto px-3.5 py-2 select-text">
                    {value === null ? (
                        <NullMark />
                    ) : (
                        <pre className={cn('font-data leading-5 wrap-anywhere whitespace-pre-wrap', !pretty && 'text-foreground')}>
                            {pretty ? <JsonView text={pretty} /> : value || <span className="text-fg4">(empty string)</span>}
                        </pre>
                    )}
                </div>
            )}

            {value !== null && (
                <footer className="flex h-8 flex-none items-center gap-3 px-3.5 text-xs text-fg3">
                    <span>{count(value.length, 'character')}</span>
                    <span>{count(value.split('\n').length, 'line')}</span>
                </footer>
            )}
        </aside>
    );
}

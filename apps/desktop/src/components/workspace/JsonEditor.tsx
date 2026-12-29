import { lazy, Suspense, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Button, iconButton } from '@/components/ui/button';
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuDestructiveItem,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuShortcut,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { ExpandIcon, MoreIcon, SearchIcon, UndoIcon } from '@/lib/icons';
import {
    clone,
    convert,
    decode,
    encode,
    inferred,
    inferTypes,
    isContainer,
    isNumber,
    joinPath,
    nextId,
    parseJson,
    PRETTY,
    problems,
    rebase,
    same,
    serialize,
    styleOf,
    walk,
    type JsonContainer,
    type JsonEntry,
    type JsonNode,
    type Parsed,
} from '@/lib/json-doc';
import { cn, count, isMac, shortcutLabel } from '@/lib/utils';
import type { TextHandle } from './JsonTextEditor';

/** Edits not applied yet, kept by whoever opened the editor so leaving the cell doesn't lose them */
export type JsonDraft = { base: string | null; doc: JsonNode | null; view: View; text: string; entered: string };
export type JsonDrafts = { read: () => JsonDraft | undefined; write: (draft: JsonDraft | undefined) => void; left?: () => void };

export type JsonEditorHandle = {
    /** One Escape: backs out of a field, then the search, then the editor (asking first when there are edits) */
    escape: () => void;
    /** A click elsewhere: closes, unless that would drop edits */
    leave: () => void;
};

type View = 'fields' | 'text';
type Row = {
    entry: JsonEntry;
    /** The row of the object or list it is in; none at the top level */
    up?: Row;
    depth: number;
    /** Its place in that container, and whether that is a list */
    index: number;
    list: boolean;
    /** The document itself, when it is a single value */
    root?: boolean;
    open?: boolean;
    duplicate?: boolean;
    moved?: boolean;
};
type Hits = { show: Set<number>; expand: Set<number>; found: number };

const TYPES = [
    ['string', 'Text'],
    ['number', 'Number'],
    ['boolean', 'True or false'],
    ['null', 'Null'],
    ['object', 'Object'],
    ['list', 'List'],
] as const;

/** How long typing in the text view pauses before the document is parsed and checked again */
const TYPING_PAUSE = 250;
// Past this many characters a document is big: it opens with every container closed (its rows would fill the panel many
// times over), its text is edited in Monaco, which draws only the lines in view (a textarea lays out all of its text on
// every key), and colouring every token costs more than it's worth
const BIG = 100_000;
const JsonTextEditor = lazy(() => import('./JsonTextEditor'));
/** How deep containers are open at first: two levels, none for a big document */
export const openDepthFor = (length: number) => (length > BIG ? 0 : 2);

// Keys, strings, numbers, true/false/null and punctuation, in the order they appear
const JSON_TOKEN = /("[^"\\]*(?:\\.[^"\\]*)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],])/g;

/** JSON coloured with the editor's syntax tokens, so it reads like the SQL above it */
export function JsonView({ text }: { text: string }) {
    if (text.length > BIG) return <>{text}</>;
    const parts: ReactNode[] = [];
    let last = 0;
    for (const m of text.matchAll(JSON_TOKEN)) {
        const i = m.index;
        if (i > last) parts.push(text.slice(last, i));
        const [whole, str, colon, num, word] = m;
        const color = str
            ? colon
                ? 'text-[var(--syn-kw)]'
                : 'text-[var(--syn-str)]'
            : num
              ? 'text-[var(--syn-num)]'
              : word
                ? 'text-[var(--syn-fn)]'
                : 'text-fg4';
        parts.push(
            <span key={i} className={color}>
                {str ?? whole}
            </span>,
        );
        if (colon) parts.push(colon);
        last = i + whole.length;
    }
    parts.push(text.slice(last));
    return <>{parts}</>;
}

/** The visible rows of a document, top to bottom */
export function flatten(doc: JsonNode, isOpen: (id: number, depth: number) => boolean, hits: Hits | null, original: Map<number, JsonEntry>): Row[] {
    if (!isContainer(doc)) return [{ entry: { id: 0, key: '', value: doc }, depth: 0, index: 0, list: false, root: true }];
    const out: Row[] = [];
    const todo: Row[] = [];
    const push = (container: JsonContainer, before: JsonNode | undefined, up: Row | undefined, depth: number) => {
        const list = container.type === 'list';
        const rows: Row[] = [];
        const keys = new Map<string, Row>();
        container.entries.forEach((entry, index) => {
            const row: Row = { entry, up, depth, index, list };
            rows.push(row);
            if (list || entry.removed) return;
            const key = decode(entry.key);
            const first = keys.get(key);
            if (first) first.duplicate = row.duplicate = true;
            else keys.set(key, row);
        });
        // A list item moved: the ones that were already here are no longer in their old order
        if (list && before && before !== container && isContainer(before)) {
            const now = rows.filter((r) => original.has(r.entry.id));
            const here = new Set(now.map((r) => r.entry.id));
            const then = before.entries.filter((e) => here.has(e.id));
            now.forEach((r, i) => (r.moved = then[i]?.id !== r.entry.id));
        }
        for (let i = rows.length - 1; i >= 0; i--) todo.push(rows[i]);
    };
    push(doc, undefined, undefined, 0);
    if (doc.type === 'list') {
        // The top list has no entry of its own to compare against: found through its items
        const first = doc.entries.find((e) => original.has(e.id));
        if (first) {
            const now = todo.filter((r) => original.has(r.entry.id)).reverse();
            const ids = new Set(now.map((r) => r.entry.id));
            const then = [...original.keys()].filter((id) => ids.has(id));
            const order = new Map(then.map((id, i) => [id, i]));
            now.forEach((r, i) => (r.moved = order.get(r.entry.id) !== i));
        }
    }
    while (todo.length) {
        const row = todo.pop()!;
        const { id, value, removed } = row.entry;
        if (hits && !hits.show.has(id)) continue;
        out.push(row);
        if (!isContainer(value) || removed) continue;
        row.open = hits ? hits.expand.has(id) : isOpen(id, row.depth);
        if (row.open) push(value, original.get(id)?.value, row, row.depth + 1);
    }
    return out;
}

/** Entries by id; the top level's come first and in order, so moves there can be told */
export function byId(doc: JsonNode | null) {
    const map = new Map<number, JsonEntry>();
    if (!doc || !isContainer(doc)) return map;
    for (const e of doc.entries) map.set(e.id, e);
    walk(doc, (e) => map.set(e.id, e));
    return map;
}

function search(doc: JsonNode, text: string): Hits {
    const q = text.toLowerCase();
    const show = new Set<number>();
    const expand = new Set<number>();
    let found = 0;
    walk(doc, (e, up) => {
        const v = e.value;
        const value = v.type === 'string' ? decode(v.raw) : v.type === 'number' ? v.raw : v.type === 'boolean' ? String(v.value) : '';
        if (!(e.key && decode(e.key).toLowerCase().includes(q)) && !value.toLowerCase().includes(q)) return;
        found++;
        show.add(e.id);
        // Its ancestors, so it can be reached; stops at one already marked
        for (let t = up; t && !expand.has(t.id); t = t.up) {
            expand.add(t.id);
            show.add(t.id);
        }
    });
    return { show, expand, found };
}

/** A key no field of this object has yet */
function freeKey(entries: JsonEntry[], wanted: string) {
    const taken = new Set(entries.filter((e) => e.key).map((e) => decode(e.key)));
    let name = wanted;
    for (let n = 2; taken.has(name); n++) name = `${wanted}_${n}`;
    return encode(name);
}

/** What stops Apply, said where it is: the text's parse when the text view is showing, else the fields */
function problemOf(parsed: Parsed | null, source: string, doc: JsonNode | null, originalDuplicates: number) {
    const next = parsed ? (parsed.ok ? parsed.root : null) : doc;
    if (parsed && !parsed.ok) return source.trim() ? `Line ${parsed.line}: ${parsed.message}` : '';
    if (!next) return '';
    const found = problems(next);
    if (found.badNumber) return 'Fix the number that is flagged';
    // The database's own duplicates stay; new ones would be merged without a word by jsonb
    if (found.duplicates > originalDuplicates) return 'Two fields share a name. Rename one';
    return '';
}

const pathOf = (row: Row) => {
    const chain: Row[] = [];
    for (let r: Row | undefined = row; r; r = r.up) chain.push(r);
    return chain.reverse().reduce((path, r) => joinPath(path, r.entry.key, r.index), '');
};

const control =
    'min-w-0 rounded-md field-box px-2 font-data text-[13px] leading-5 text-foreground outline-none placeholder:text-fg4 disabled:opacity-100';

type Props = {
    /** The cell's text now, or null for NULL */
    value: string | null;
    nullable: boolean;
    readOnly?: boolean;
    /** The new text, null for NULL, or undefined when nothing changed */
    onApply: (to: string | null | undefined) => void;
    onCancel: () => void;
    /** Stays on screen after Apply (the value panel), so Apply and Cancel wait for an edit */
    inline?: boolean;
    drafts?: JsonDrafts;
    ref?: Ref<JsonEditorHandle>;
    className?: string;
};

/**
 * Edits a JSON value: as a tree of fields, or as text. What isn't edited is written back as it was
 * (see lib/json-doc). Remount (a new `key`) to take another value
 */
export function JsonEditor({ value, nullable, readOnly = false, onApply, onCancel, inline, drafts, ref, className }: Props) {
    const [start] = useState(() => {
        const parsed = value === null || value === '' ? null : parseJson(value);
        const original = parsed?.ok ? parsed.root : null;
        const broken = !!parsed && !parsed.ok;
        const saved = drafts?.read();
        const draft: JsonDraft =
            saved && saved.base === value
                ? saved
                : { base: value, doc: original, view: broken ? 'text' : 'fields', text: broken ? value! : '', entered: broken ? value! : '' };
        return { original, draft };
    });
    const { original } = start;
    const originals = useMemo(() => byId(original), [original]);
    const [doc, setDoc] = useState(start.draft.doc);
    const [view, setView] = useState(start.draft.view);
    const [text, setText] = useState(start.draft.text);
    // The text view's text as it was entered: unchanged, the fields are still the truth
    const [entered, setEntered] = useState(start.draft.entered);
    const [open, setOpen] = useState<{ all: boolean | null; flipped: Set<number> }>({ all: null, flipped: new Set() });
    const [query, setQuery] = useState('');
    const [hits, setHits] = useState<Hits | null>(null);
    const [active, setActive] = useState<number | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [refused, setRefused] = useState('');
    const [target, setTarget] = useState<number | 'tree' | null>(null);

    const rows = useMemo(() => {
        const isOpen = (id: number, depth: number) => (open.all ?? depth < openDepthFor(value?.length ?? 0)) !== open.flipped.has(id);
        return doc ? flatten(doc, isOpen, hits, originals) : [];
    }, [doc, open, hits, originals, value]);
    const current = rows.find((r) => r.entry.id === active) ?? rows[0];

    const textView = view === 'text';
    // Parsing and checking a big document costs far more than a keystroke may: they follow the typing a moment behind.
    // Apply and the view switch read the text itself, so they are never behind
    const [settled, setSettled] = useState(text);
    // Big text is edited in Monaco, which holds the text itself: `textHandle` reads and replaces it, and `text` follows a
    // pause behind. A paste past the limit hands the textarea's text over to it
    const [bigText, setBigText] = useState(text.length > BIG);
    const textHandle = useRef<TextHandle | null>(null);
    useEffect(() => {
        if (settled === text) return;
        const timer = setTimeout(() => setSettled(text), TYPING_PAUSE);
        return () => clearTimeout(timer);
    }, [text, settled]);
    /** Text put there by the editor itself (a view switch, Format): nothing to wait for */
    const putText = (next: string) => {
        setText(next);
        setSettled(next);
        // Monaco, once it is there, takes the new text as an edit, so undo still works
        if (textHandle.current) textHandle.current.write(next);
        else setBigText(next.length > BIG);
    };
    /** What is in the text view this instant */
    const liveText = () => (textView && bigText ? (textHandle.current?.read() ?? text) : text);
    /** The text view's text changed; Monaco's arrives after a pause, so there is nothing more to wait for */
    const typedText = (next: string, paused: boolean) => {
        setText(next);
        setRefused('');
        if (paused) setSettled(next);
        else if (next.length > BIG) {
            setSettled(next);
            setBigText(true);
        }
    };
    const typed = useMemo(() => (textView ? parseJson(settled) : null), [textView, settled]);
    const docDirty = useMemo(() => (doc && original ? !same(original, doc) : doc !== original), [doc, original]);
    const retyped = textView && text !== entered;
    const dirty = !readOnly && (docDirty || retyped);

    // What stops Apply, said where it is
    const originalDuplicates = useMemo(() => (original ? problems(original).duplicates : 0), [original]);
    const problem = useMemo(() => problemOf(typed, settled, doc, originalDuplicates), [typed, settled, doc, originalDuplicates]);

    // New fields whose type is still open: what is typed in one reads as a number, true, false or null when it is one
    // (Change type, in the row's menu, sets it for good)
    const fresh = useRef(new Set<number>());
    const closed = useRef(false);
    // What was typed in the last moment is saved too, when the editor goes
    const draftOf = (at: string): JsonDraft => ({ base: value, doc, view, text: at, entered });
    useEffect(() => {
        if (!closed.current) drafts?.write(dirty ? draftOf(settled) : undefined);
    }, [dirty, doc, view, settled, entered]);
    const latest = useRef({ dirty, draft: draftOf(text) });
    useEffect(() => {
        latest.current = { dirty, draft: draftOf(text) };
    }, [dirty, doc, view, text, entered]);
    useEffect(
        () => () => {
            const l = latest.current;
            if (l.dirty && !closed.current) {
                drafts?.write(l.draft);
                drafts?.left?.();
            }
        },
        [],
    );

    const end = () => {
        closed.current = true;
        drafts?.write(undefined);
    };
    const cancel = () => {
        end();
        onCancel();
    };
    const apply = () => {
        if (readOnly) return;
        // Parsed now, whatever the pause has caught up with
        const live = liveText();
        const parsed = textView && live !== entered ? parseJson(live) : null;
        if (problemOf(textView ? (parsed ?? typed) : null, live, doc, originalDuplicates)) return;
        let next = doc && inferTypes(doc, fresh.current);
        if (parsed?.ok) next = parsed.root;
        end();
        if (!next || (original && same(original, next))) return onApply(undefined);
        onApply(serialize(next, value ? styleOf(value) : undefined));
    };

    const scrollRef = useRef<HTMLDivElement>(null);
    const virtualizer = useVirtualizer({
        count: textView ? 0 : rows.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => 30,
        getItemKey: (i) => rows[i].entry.id,
        overscan: 8,
        initialRect: { width: 400, height: 400 },
    });

    const focusIn = (id: number, part = '') => {
        requestAnimationFrame(() => {
            const el = scrollRef.current?.querySelector<HTMLElement>(`[data-row-id="${id}"]`);
            const field = part ? el?.querySelector<HTMLElement>(part) : el;
            field?.focus({ preventScroll: false });
            if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
        });
    };
    const focusRow = (row: Row) => {
        setActive(row.entry.id);
        virtualizer.scrollToIndex(rows.indexOf(row));
        focusIn(row.entry.id);
    };
    useEffect(() => {
        // The popover takes focus to its first row; the panel leaves it on the grid
        if (!inline && current) focusIn(current.entry.id);
    }, []);

    const containerOf = (up: Row | undefined) => (up ? up.entry.value : doc) as JsonContainer;
    /** Puts a new set of entries into the container `up` names, and rebuilds the way down to it */
    const write = (up: Row | undefined, entries: JsonEntry[]) => {
        let node: JsonNode = { type: containerOf(up).type, entries };
        for (let r = up; r; r = r.up) {
            const parent = containerOf(r.up);
            const inner: JsonNode = node;
            node = { type: parent.type, entries: parent.entries.map((e) => (e.id === r.entry.id ? { ...e, value: inner } : e)) };
        }
        setDoc(node);
        setRefused('');
    };
    const setEntry = (row: Row, entry: JsonEntry) => {
        if (row.root) return setDoc(entry.value);
        write(
            row.up,
            containerOf(row.up).entries.map((e) => (e.id === entry.id ? entry : e)),
        );
    };
    /** A typed value; back to what it was is the original again, escapes and all */
    const setValue = (row: Row, next: JsonNode) => {
        const before = row.root ? original : originals.get(row.entry.id)?.value;
        setEntry(row, { ...row.entry, value: before && !isContainer(next) && same(before, next) ? before : next });
    };
    const rename = (row: Row, name: string) => {
        const before = originals.get(row.entry.id)?.key;
        setEntry(row, { ...row.entry, key: before && decode(before) === name ? before : encode(name) });
    };
    const flip = (id: number) =>
        setOpen((o) => {
            const flipped = new Set(o.flipped);
            if (!flipped.delete(id)) flipped.add(id);
            return { ...o, flipped };
        });
    const setAll = (all: boolean) => setOpen({ all, flipped: new Set() });

    /** A new field or item: after `after`, or at the end of the container `up` names */
    const add = (up: Row | undefined, after?: Row) => {
        const { type, entries } = containerOf(up);
        const id = nextId();
        fresh.current.add(id);
        const entry: JsonEntry = { id, key: type === 'list' ? '' : freeKey(entries, 'field'), value: { type: 'string', raw: '""' } };
        const at = after ? after.index + 1 : entries.length;
        write(up, [...entries.slice(0, at), entry, ...entries.slice(at)]);
        if (up && !up.open) flip(up.entry.id);
        setQuery('');
        setHits(null);
        setActive(id);
        // Once it has rendered, at the end of a long list included
        requestAnimationFrame(() => {
            scrollRef.current?.querySelector(`[data-row-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
            focusIn(id, type === 'list' ? '[data-value]' : '[data-key]');
        });
        if (!after && !up) requestAnimationFrame(() => virtualizer.scrollToIndex(entries.length));
    };
    const duplicate = (row: Row) => {
        const { entries } = containerOf(row.up);
        const id = nextId();
        const key = row.list ? '' : freeKey(entries, `${decode(row.entry.key)}_copy`);
        const copy = { id, key, value: clone(row.entry.value) };
        write(row.up, [...entries.slice(0, row.index + 1), copy, ...entries.slice(row.index + 1)]);
        setActive(id);
        focusIn(id);
    };
    const remove = (row: Row) => {
        if (row.root) return;
        // One that was never in the database just goes; the rest stay struck through until applied
        if (originals.has(row.entry.id)) return setEntry(row, { ...row.entry, removed: true });
        const at = rows.indexOf(row);
        const next = rows.slice(at + 1).find((r) => r.depth <= row.depth) ?? rows[at - 1];
        write(
            row.up,
            containerOf(row.up).entries.filter((e) => e.id !== row.entry.id),
        );
        if (next) {
            setActive(next.entry.id);
            focusIn(next.entry.id);
        }
    };
    const restore = (row: Row) => setEntry(row, { ...row.entry, removed: false });
    const move = (row: Row, by: 1 | -1) => {
        const entries = [...containerOf(row.up).entries];
        const to = row.index + by;
        if (to < 0 || to >= entries.length) return;
        [entries[row.index], entries[to]] = [entries[to], entries[row.index]];
        write(row.up, entries);
        focusIn(row.entry.id);
    };
    const revert = (row: Row) => {
        if (row.root) return original && setDoc(original);
        const before = originals.get(row.entry.id);
        if (before) setEntry(row, before);
    };
    const stateOf = (row: Row) => {
        const before = row.root ? original && { ...row.entry, value: original } : originals.get(row.entry.id);
        if (!before) return 'added';
        const now = row.entry;
        if (now.removed) return 'removed';
        if (row.moved || (now.key && decode(now.key) !== decode(before.key))) return 'edited';
        // An open object or list leaves the mark to the rows inside it
        if (row.open && now.value.type === before.value.type) return undefined;
        return same(before.value, now.value) ? undefined : 'edited';
    };

    const show = (next: View) => {
        if (next === view) return;
        const live = liveText();
        setConfirming(false);
        if (next === 'text') {
            const shown = doc ? serialize(inferTypes(doc, fresh.current), PRETTY) : '';
            putText(shown);
            setEntered(shown);
        } else if (live !== entered) {
            const parsed = parseJson(live);
            if (!parsed.ok) return setRefused('Fields can’t show text that isn’t valid JSON yet');
            setDoc(original ? rebase(original, parsed.root) : parsed.root);
            setQuery('');
            setHits(null);
        } else if (!doc && entered) return setRefused('Fields can’t show text that isn’t valid JSON yet');
        setRefused('');
        setView(next);
    };
    const format = () => {
        const live = liveText();
        // The parse that follows the typing is this one, unless the typing is ahead of it
        const parsed = live === settled && typed ? typed : parseJson(live);
        if (parsed.ok) putText(serialize(parsed.root, PRETTY));
    };

    const requestCancel = () => (dirty ? setConfirming(true) : cancel());
    const escape = () => {
        const focused = document.activeElement as HTMLElement | null;
        const row = focused?.closest<HTMLElement>('[data-row-id]');
        if (confirming) setConfirming(false);
        else if (row && row !== focused) row.focus();
        else if (query) {
            setQuery('');
            setHits(null);
        } else requestCancel();
    };
    useImperativeHandle(ref, () => ({ escape, leave: requestCancel }));

    const onKeyDown = (e: KeyboardEvent) => {
        if ((isMac ? e.metaKey : e.ctrlKey) && e.key === 'Enter') apply();
        // In a popover, its own Escape handler calls `escape`
        else if (inline && e.key === 'Escape') escape();
        else return;
        e.preventDefault();
        e.stopPropagation();
    };

    const onTreeKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        const el = e.target as HTMLElement;
        const row = rows.find((r) => r.entry.id === Number(el.closest<HTMLElement>('[data-row-id]')?.dataset.rowId));
        if (!row || e.ctrlKey || e.metaKey || e.altKey) return;
        if (!el.hasAttribute('data-row-id')) {
            // Inside a field, Enter is done with it (Shift+Enter is a new line)
            if (e.key === 'Enter' && !e.shiftKey && el.tagName !== 'BUTTON') {
                e.preventDefault();
                focusRow(row);
            }
            return;
        }
        const at = rows.indexOf(row);
        const container = isContainer(row.entry.value) && !row.entry.removed;
        if (e.key === 'ArrowDown') rows[at + 1] && focusRow(rows[at + 1]);
        else if (e.key === 'ArrowUp') rows[at - 1] && focusRow(rows[at - 1]);
        else if (e.key === 'Home') focusRow(rows[0]);
        else if (e.key === 'End') focusRow(rows[rows.length - 1]);
        else if (e.key === 'ArrowRight') {
            if (container && !row.open && !hits) flip(row.entry.id);
            else if (row.open && rows[at + 1]) focusRow(rows[at + 1]);
        } else if (e.key === 'ArrowLeft') {
            if (row.open && !hits) flip(row.entry.id);
            else if (row.up) focusRow(rows.find((r) => r.entry.id === row.up!.entry.id)!);
        } else if (e.key === 'Enter' || e.key === 'F2') {
            if (container) e.key === 'F2' ? focusIn(row.entry.id, '[data-key]') : hits || flip(row.entry.id);
            else focusIn(row.entry.id, '[data-value]');
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && !readOnly) remove(row);
        else return;
        e.preventDefault();
    };

    const targetRow = typeof target === 'number' ? rows.find((r) => r.entry.id === target) : undefined;
    // Focus goes where the chosen item put it, not back to where the menu opened
    const menu = (
        <ContextMenuContent className="w-56" onCloseAutoFocus={(e) => e.preventDefault()}>
            {targetRow && !readOnly && (
                <>
                    {targetRow.entry.removed ? (
                        <ContextMenuItem onSelect={() => restore(targetRow)}>Restore</ContextMenuItem>
                    ) : (
                        <>
                            {isContainer(targetRow.entry.value) && (
                                <ContextMenuItem onSelect={() => add(targetRow)}>
                                    Add {targetRow.entry.value.type === 'list' ? 'item' : 'field'} inside
                                </ContextMenuItem>
                            )}
                            {!targetRow.root && (
                                <>
                                    <ContextMenuItem onSelect={() => add(targetRow.up, targetRow)}>
                                        Add {targetRow.list ? 'item' : 'field'} below
                                    </ContextMenuItem>
                                    <ContextMenuItem onSelect={() => duplicate(targetRow)}>Duplicate</ContextMenuItem>
                                </>
                            )}
                            {targetRow.list && (
                                <>
                                    <ContextMenuItem disabled={targetRow.index === 0} onSelect={() => move(targetRow, -1)}>
                                        Move up
                                    </ContextMenuItem>
                                    <ContextMenuItem
                                        disabled={targetRow.index === containerOf(targetRow.up).entries.length - 1}
                                        onSelect={() => move(targetRow, 1)}
                                    >
                                        Move down
                                    </ContextMenuItem>
                                </>
                            )}
                            <ContextMenuSub>
                                <ContextMenuSubTrigger>Change type</ContextMenuSubTrigger>
                                <ContextMenuSubContent className="w-44">
                                    {TYPES.map(([type, label]) => (
                                        <ContextMenuItem
                                            key={type}
                                            disabled={targetRow.entry.value.type === type}
                                            onSelect={() => {
                                                const to = convert(targetRow.entry.value, type);
                                                // A value that can't become that type stays as it is, and the reason is said
                                                if (!to.ok) return setRefused(to.message);
                                                fresh.current.delete(targetRow.entry.id);
                                                setValue(targetRow, to.node);
                                            }}
                                        >
                                            {label}
                                        </ContextMenuItem>
                                    ))}
                                </ContextMenuSubContent>
                            </ContextMenuSub>
                            {originals.has(targetRow.entry.id) && stateOf(targetRow) && (
                                <ContextMenuItem onSelect={() => revert(targetRow)}>Undo changes</ContextMenuItem>
                            )}
                            {!targetRow.root && (
                                <>
                                    <ContextMenuSeparator />
                                    <ContextMenuDestructiveItem onSelect={() => remove(targetRow)}>
                                        Remove
                                        <ContextMenuShortcut>Delete</ContextMenuShortcut>
                                    </ContextMenuDestructiveItem>
                                </>
                            )}
                        </>
                    )}
                    <ContextMenuSeparator />
                </>
            )}
            <ContextMenuItem onSelect={() => setAll(true)}>Expand all</ContextMenuItem>
            <ContextMenuItem onSelect={() => setAll(false)}>Collapse all</ContextMenuItem>
        </ContextMenuContent>
    );
    /** A “more” button opens the same menu a right-click does */
    const openMenu = (e: { currentTarget: Element }) => {
        const box = e.currentTarget.getBoundingClientRect();
        e.currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: box.left, clientY: box.bottom }));
    };

    const renderRow = (row: Row) => {
        const { entry, depth } = row;
        const node = entry.value;
        const state = readOnly ? undefined : stateOf(row);
        const removed = !!entry.removed;
        const locked = readOnly || removed;
        const isActive = current?.entry.id === entry.id;
        const tab = isActive ? 0 : -1;
        const badNumber = node.type === 'number' && !isNumber(node.raw);
        const flag = badNumber ? 'Not a number' : row.duplicate ? 'Another field has this name' : '';
        const name = row.root ? 'Value' : row.list ? `Item ${row.index + 1}` : decode(entry.key) || 'Unnamed field';
        const string = node.type === 'string' ? decode(node.raw) : '';
        return (
            <div
                role="row"
                data-row-id={entry.id}
                tabIndex={tab}
                aria-level={depth + 1}
                aria-expanded={isContainer(node) ? !!row.open : undefined}
                aria-label={`${pathOf(row) || 'Value'}${state ? `, ${state}` : ''}${flag ? `, ${flag}` : ''}`}
                onFocus={() => setActive(entry.id)}
                className={cn(
                    'group/row flex min-h-7.5 items-start gap-1 rounded-md py-px pr-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset',
                    isActive && 'bg-fill/50',
                    flag && 'bg-danger-soft',
                    removed && 'text-fg3 line-through decoration-pencil',
                )}
                style={{ paddingLeft: Math.min(depth, 8) * 14 + 4 }}
            >
                <div role="gridcell" className="flex h-7 w-5 flex-none items-center justify-center">
                    {isContainer(node) && !removed && (
                        <button
                            type="button"
                            tabIndex={-1}
                            aria-label={`${row.open ? 'Collapse' : 'Expand'} ${name}`}
                            disabled={!!hits}
                            onClick={() => flip(entry.id)}
                            className={cn(iconButton, 'size-5')}
                        >
                            <ExpandIcon className={cn('size-3.5 transition-transform', row.open && 'rotate-90')} aria-hidden />
                        </button>
                    )}
                </div>
                {!row.root && (
                    <div role="gridcell" className={cn('flex h-7 flex-none items-center', row.list ? 'w-9' : 'w-[32%]')}>
                        {row.list ? (
                            <span className="px-1.5 font-data text-xs text-fg4">{row.index}</span>
                        ) : (
                            <input
                                data-key
                                tabIndex={tab}
                                aria-label={`Name of ${name}`}
                                aria-invalid={row.duplicate || undefined}
                                readOnly={locked}
                                value={decode(entry.key)}
                                onChange={(e) => rename(row, e.target.value)}
                                spellCheck={false}
                                autoComplete="off"
                                title={decode(entry.key)}
                                className={cn(
                                    'h-7 w-full min-w-0 truncate rounded-md bg-transparent px-1.5 font-data text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/70',
                                    !locked && 'hover:bg-fill focus:bg-well',
                                )}
                            />
                        )}
                    </div>
                )}
                <div role="gridcell" className="min-w-0 flex-1">
                    {node.type === 'string' ? (
                        <textarea
                            data-value
                            tabIndex={tab}
                            aria-label={`Text of ${name}`}
                            readOnly={locked}
                            rows={Math.min(Math.max(string.split('\n', 6).length, Math.ceil(string.length / 34)), 6) || 1}
                            value={string}
                            // A textarea hands back \n only: keep the CRLF line ends a value came with
                            onChange={(e) =>
                                setValue(row, {
                                    type: 'string',
                                    raw: encode(string.includes('\r\n') ? e.target.value.replace(/\n/g, '\r\n') : e.target.value),
                                })
                            }
                            // Leaving a new field settles its type (a number, true, false, null or text)
                            onBlur={() => {
                                if (!fresh.current.has(entry.id) || locked) return;
                                const next = inferred(string);
                                if (next.type !== 'string') setValue(row, next);
                            }}
                            spellCheck={false}
                            autoComplete="off"
                            placeholder={fresh.current.has(entry.id) ? 'Text, a number, true, false or null' : 'Empty text'}
                            className={cn(control, 'block w-full resize-none py-1')}
                        />
                    ) : node.type === 'number' ? (
                        <input
                            data-value
                            tabIndex={tab}
                            inputMode="decimal"
                            aria-label={`Number of ${name}`}
                            aria-invalid={badNumber || undefined}
                            readOnly={locked}
                            value={node.raw}
                            onChange={(e) => setValue(row, { type: 'number', raw: e.target.value.trim() })}
                            spellCheck={false}
                            autoComplete="off"
                            className={cn(control, 'h-7 w-full text-[var(--syn-num)]')}
                        />
                    ) : node.type === 'boolean' ? (
                        <div role="group" aria-label={`True or false for ${name}`} className="flex h-7 items-center gap-0.5">
                            {[true, false].map((b) => (
                                <button
                                    key={String(b)}
                                    type="button"
                                    data-value={node.value === b || undefined}
                                    tabIndex={tab}
                                    disabled={locked}
                                    aria-pressed={node.value === b}
                                    onClick={() => setValue(row, { type: 'boolean', value: b })}
                                    className="h-7 rounded-md px-2 text-[13px] text-fg3 outline-none enabled:hover:bg-fill focus-visible:ring-2 focus-visible:ring-ring/70 aria-pressed:bg-fill aria-pressed:font-medium aria-pressed:text-foreground"
                                >
                                    {String(b)}
                                </button>
                            ))}
                        </div>
                    ) : node.type === 'null' ? (
                        <span className="flex h-7 items-center px-2 font-data text-xs text-fg4">null</span>
                    ) : (
                        <button
                            type="button"
                            // The chevron is the keyboard's way in; this only widens the click target
                            tabIndex={-1}
                            disabled={!!hits || removed}
                            onClick={() => flip(entry.id)}
                            className="flex h-7 w-full cursor-default items-center px-2 text-left text-xs text-fg3 outline-none"
                        >
                            {count(node.entries.filter((e) => !e.removed).length, node.type === 'list' ? 'item' : 'field')}
                        </button>
                    )}
                    {flag && <p className="px-2 pb-1 text-xs text-danger">{flag}</p>}
                </div>
                <div role="gridcell" className="flex h-7 flex-none items-center gap-0.5">
                    <span aria-hidden className={cn('size-1.5 rounded-full', state && 'bg-pencil')} />
                    {removed ? (
                        <button
                            type="button"
                            tabIndex={tab}
                            aria-label={`Restore ${name}`}
                            title="Restore"
                            onClick={() => restore(row)}
                            className={iconButton}
                        >
                            <UndoIcon className="size-3.5" aria-hidden />
                        </button>
                    ) : readOnly ? (
                        <span className="w-1" />
                    ) : (
                        <button
                            type="button"
                            tabIndex={tab}
                            aria-label={`More for ${name}`}
                            aria-haspopup="menu"
                            title="More"
                            onClick={openMenu}
                            className={cn(iconButton, !isActive && 'opacity-0 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100')}
                        >
                            <MoreIcon className="size-3.5" aria-hidden />
                        </button>
                    )}
                </div>
            </div>
        );
    };

    const container = doc && isContainer(doc) ? doc : undefined;
    const tabButton = (to: View, label: string) => (
        <Button type="button" variant="ghost" aria-pressed={view === to} onClick={() => show(to)}>
            {label}
        </Button>
    );

    return (
        <div className={cn('flex min-h-0 flex-col', className)} onKeyDown={onKeyDown}>
            <div className="flex flex-none items-center gap-1 p-1.5">
                <span role="group" aria-label="View as" className="flex gap-0.5">
                    {tabButton('fields', 'Fields')}
                    {tabButton('text', 'Text')}
                </span>
                {textView ? (
                    !readOnly && (
                        <Button type="button" variant="ghost" className="ml-auto" disabled={!typed?.ok} onClick={format}>
                            Format
                        </Button>
                    )
                ) : container ? (
                    <>
                        <label className="ml-auto flex h-(--control) min-w-0 flex-1 items-center gap-1.5 rounded-md field-box px-2">
                            <SearchIcon className="size-3.5 flex-none text-fg4" aria-hidden />
                            <input
                                type="search"
                                value={query}
                                onChange={(e) => {
                                    setQuery(e.target.value);
                                    setHits(e.target.value ? search(container, e.target.value) : null);
                                }}
                                aria-label="Find a field or value"
                                placeholder="Find…"
                                spellCheck={false}
                                autoComplete="off"
                                className="w-full min-w-0 bg-transparent text-[13px] outline-none placeholder:text-fg4"
                            />
                        </label>
                        {hits && (
                            <span role="status" className="flex-none text-xs text-fg3">
                                {hits.found ? count(hits.found, 'match', 'matches') : 'No matches'}
                            </span>
                        )}
                        <ContextMenu onOpenChange={(o) => !o && setTarget(null)}>
                            <ContextMenuTrigger asChild>
                                <button
                                    type="button"
                                    aria-label="Expand or collapse all"
                                    aria-haspopup="menu"
                                    title="Expand or collapse all"
                                    onContextMenu={() => setTarget('tree')}
                                    onClick={openMenu}
                                    className={cn(iconButton, 'size-(--control)')}
                                >
                                    <MoreIcon className="size-4" aria-hidden />
                                </button>
                            </ContextMenuTrigger>
                            {target === 'tree' && menu}
                        </ContextMenu>
                    </>
                ) : null}
            </div>

            {textView ? (
                <div className="mx-1.5 flex min-h-0 flex-auto flex-col rounded-md field-box">
                    {bigText ? (
                        <div className="h-[50vh] min-h-0 flex-auto">
                            <Suspense fallback={null}>
                                <JsonTextEditor
                                    initial={text}
                                    readOnly={readOnly}
                                    handle={textHandle}
                                    onChange={(t) => typedText(t, true)}
                                    onApply={apply}
                                />
                            </Suspense>
                        </div>
                    ) : (
                        <TextArea text={text} readOnly={readOnly} invalid={!!problem} onChange={(t) => typedText(t, false)} />
                    )}
                </div>
            ) : !doc ? (
                <div className="flex flex-col items-center gap-2 px-4 py-6">
                    <p className="text-xs text-fg3">{value === null ? 'This cell is NULL. Start with:' : 'This cell is empty. Start with:'}</p>
                    <div className="flex gap-1">
                        {(['object', 'list'] as const).map((type) => (
                            <Button
                                key={type}
                                type="button"
                                variant="ghost"
                                autoFocus={!inline && type === 'object'}
                                onClick={() => setDoc({ type, entries: [] })}
                            >
                                {type === 'object' ? 'Object' : 'List'}
                            </Button>
                        ))}
                    </div>
                </div>
            ) : (
                <ContextMenu onOpenChange={(o) => !o && setTarget(null)}>
                    <ContextMenuTrigger asChild>
                        <div
                            ref={scrollRef}
                            // Capped, so a host with no height of its own never makes this render every row
                            className="max-h-[80vh] min-h-0 flex-auto overflow-auto px-1.5"
                            onKeyDown={onTreeKeyDown}
                            onContextMenu={(e) => {
                                const id = (e.target as HTMLElement).closest<HTMLElement>('[data-row-id]')?.dataset.rowId;
                                setTarget(id === undefined ? 'tree' : Number(id));
                            }}
                        >
                            <div
                                role="treegrid"
                                aria-label="JSON fields"
                                aria-rowcount={rows.length}
                                className="relative w-full"
                                style={{ height: virtualizer.getTotalSize() }}
                            >
                                {virtualizer.getVirtualItems().map((item) => (
                                    <div
                                        key={item.key}
                                        role="presentation"
                                        data-index={item.index}
                                        ref={virtualizer.measureElement}
                                        className="absolute left-0 w-full"
                                        style={{ top: item.start }}
                                    >
                                        {rows[item.index] && renderRow(rows[item.index])}
                                    </div>
                                ))}
                            </div>
                            {container && !rows.length && (
                                <p className="px-2 py-2 text-xs text-fg3">
                                    {hits ? 'No field or value matches' : `An empty ${container.type === 'list' ? 'list' : 'object'}`}
                                </p>
                            )}
                            {container && !readOnly && !hits && (
                                <Button type="button" variant="ghost" className="mt-0.5 ml-5" onClick={() => add(undefined)}>
                                    Add {container.type === 'list' ? 'item' : 'field'}
                                </Button>
                            )}
                        </div>
                    </ContextMenuTrigger>
                    {target !== null && menu}
                </ContextMenu>
            )}

            {(problem || refused) && (
                <p role="alert" className="flex-none px-3 pt-1.5 text-xs wrap-anywhere text-danger">
                    {problem || refused}
                    {refused && problem ? `. ${refused}` : ''}
                </p>
            )}
            {!readOnly && (
                <div className="flex flex-none flex-wrap items-center gap-1 p-1.5">
                    {confirming ? (
                        <>
                            <p role="alert" className="mr-auto pl-1.5 text-xs font-medium">
                                Discard your edits?
                            </p>
                            <Button type="button" variant="ghost" autoFocus onClick={() => setConfirming(false)}>
                                Keep editing
                            </Button>
                            <Button type="button" variant="destructive" onClick={cancel}>
                                Discard
                            </Button>
                        </>
                    ) : (
                        <>
                            {nullable && value !== null && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    onClick={() => {
                                        end();
                                        onApply(null);
                                    }}
                                >
                                    Set NULL
                                </Button>
                            )}
                            {inline && dirty && <span className="pl-1.5 text-xs text-pencil-text">Not applied</span>}
                            <Button type="button" variant="ghost" className="ml-auto" disabled={inline && !dirty} onClick={cancel}>
                                Cancel
                            </Button>
                            <Button
                                type="button"
                                disabled={!!problem || (inline && !dirty)}
                                onClick={apply}
                                title={`Apply (${shortcutLabel('Ctrl+Enter')})`}
                            >
                                Apply
                            </Button>
                        </>
                    )}
                </div>
            )}
        </div>
    );
}

/** The text view of a small document: a textarea over the same text coloured, so it grows with what is in it */
function TextArea({ text, readOnly, invalid, onChange }: { text: string; readOnly: boolean; invalid: boolean; onChange: (text: string) => void }) {
    const type = 'px-2 py-1.5 font-data text-[13px] leading-5';
    return (
        <div className="min-h-24 flex-auto overflow-auto">
            <div className="relative min-h-full">
                <pre aria-hidden className={cn(type, 'wrap-anywhere whitespace-pre-wrap')}>
                    <JsonView text={text} />{' '}
                </pre>
                <textarea
                    autoFocus
                    aria-label="JSON text"
                    aria-invalid={invalid || undefined}
                    readOnly={readOnly}
                    value={text}
                    onChange={(e) => onChange(e.target.value)}
                    spellCheck={false}
                    autoComplete="off"
                    className={cn(
                        type,
                        'absolute inset-0 size-full resize-none overflow-hidden bg-transparent wrap-anywhere text-transparent caret-foreground outline-none',
                    )}
                />
            </div>
        </div>
    );
}

// JSON as a document that loses nothing: numbers, strings and keys keep their source text (2^53+1,
// 1.10, 1e400, \u escapes), key order and duplicate keys survive. Never JSON.parse/stringify a whole
// document. Everything walks with its own stack, so deep nesting can't overflow. Pure, so tests can load it

export type JsonContainer = { type: 'object' | 'list'; entries: JsonEntry[] };
export type JsonNode =
    JsonContainer | { type: 'string'; raw: string } | { type: 'number'; raw: string } | { type: 'boolean'; value: boolean } | { type: 'null' };

/** A field or list item. `key` is the source token, quotes included ('' in a list); `removed` is staged in the editor only */
export type JsonEntry = { id: number; key: string; value: JsonNode; removed?: boolean };

export type JsonError = { line: number; column: number; message: string };
export type Parsed = { ok: true; root: JsonNode } | ({ ok: false } & JsonError);

let lastId = 0;
export const nextId = () => ++lastId;

export const isContainer = (n: JsonNode): n is JsonContainer => n.type === 'object' || n.type === 'list';

/** A string token's text */
export const decode = (raw: string): string => (raw.includes('\\') ? (JSON.parse(raw) as string) : raw.slice(1, -1));
export const encode = (text: string) => JSON.stringify(text);

// Unrolled, so a megabyte string doesn't backtrack
// eslint-disable-next-line no-control-regex
const STRING = /"[^"\\\x00-\x1f]*(?:\\(?:["\\/bfnrt]|u[\da-fA-F]{4})[^"\\\x00-\x1f]*)*"/y;
const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WORD = /true|false|null/y;
const SPACE = /[ \t\n\r]*/y;

export const isNumber = (raw: string) => {
    NUMBER.lastIndex = 0;
    return NUMBER.exec(raw)?.[0] === raw;
};

export function parseJson(text: string): Parsed {
    let at = 0;
    const fail = (message: string, where = at): Parsed => {
        const before = text.slice(0, where).split('\n');
        return { ok: false, line: before.length, column: before[before.length - 1].length + 1, message };
    };
    const space = () => {
        SPACE.lastIndex = at;
        SPACE.exec(text);
        at = SPACE.lastIndex;
    };
    const token = (pattern: RegExp) => {
        pattern.lastIndex = at;
        const found = pattern.exec(text)?.[0];
        if (found !== undefined) at += found.length;
        return found;
    };

    const open: JsonContainer[] = [];
    let root: JsonNode | undefined;
    let key = '';
    for (;;) {
        // One value, after its key when inside an object
        space();
        const c = text[at];
        let value: JsonNode;
        if (c === '{' || c === '[') {
            value = { type: c === '{' ? 'object' : 'list', entries: [] };
            at++;
        } else if (c === '"') {
            const raw = token(STRING);
            if (raw === undefined) return fail('this text isn’t closed, or has a bad escape or line break');
            value = { type: 'string', raw };
        } else {
            const number = token(NUMBER);
            if (number !== undefined) value = { type: 'number', raw: number };
            else {
                const word = token(WORD);
                if (word === undefined) return fail(at >= text.length ? 'expected a value' : `expected a value, found “${c}”`);
                value = word === 'null' ? { type: 'null' } : { type: 'boolean', value: word === 'true' };
            }
        }
        const parent = open[open.length - 1];
        if (parent) parent.entries.push({ id: nextId(), key, value });
        else root = value;

        // Then whatever follows it: into a new container, or a comma, or the ends of the ones it closes
        let fresh = isContainer(value);
        if (fresh) open.push(value as JsonContainer);
        for (;;) {
            space();
            const inside = open[open.length - 1];
            if (!inside) return at >= text.length ? { ok: true, root: root! } : fail('unexpected text after the end');
            const close = inside.type === 'object' ? '}' : ']';
            if (text[at] === close) {
                at++;
                open.pop();
                fresh = false;
                continue;
            }
            if (!fresh) {
                if (text[at] !== ',') return fail(`expected a comma or “${close}”`);
                at++;
                space();
                if (text[at] === close) return fail('remove the comma after the last one', at - 1);
            }
            key = '';
            if (inside.type === 'object') {
                if (text[at] !== '"') return fail('expected a key in quotes');
                const raw = token(STRING);
                if (raw === undefined) return fail('this key isn’t closed, or has a bad escape');
                key = raw;
                space();
                if (text[at] !== ':') return fail('expected a colon after the key');
                at++;
            }
            break;
        }
    }
}

export type JsonStyle = { indent: string; space: boolean };
export const COMPACT: JsonStyle = { indent: '', space: false };
export const PRETTY: JsonStyle = { indent: '  ', space: true };
// Past this depth indentation stops growing: a very deep document would otherwise be mostly spaces
const MAX_INDENT = 32;

/** How a source text is laid out, so writing it back doesn't reformat what wasn't edited */
export function styleOf(text: string): JsonStyle {
    const indent = /^\s*[[{][ \t\r]*\n([ \t]+)/.exec(text)?.[1];
    return indent ? { indent, space: true } : { indent: '', space: /[,:] /.test(text.slice(0, 2000)) };
}

/** The document's text; removed entries are left out. Stops early past `max` characters */
export function serialize(root: JsonNode, style: JsonStyle = COMPACT, max = Infinity): string {
    const out: string[] = [];
    let length = 0;
    const write = (s: string) => {
        out.push(s);
        length += s.length;
    };
    const { indent, space } = style;
    const line = (depth: number) => (indent ? `\n${indent.repeat(Math.min(depth, MAX_INDENT))}` : '');
    type Frame = { entries: JsonEntry[]; at: number; object: boolean; depth: number };
    const stack: Frame[] = [];
    const value = (n: JsonNode, depth: number) => {
        if (isContainer(n)) {
            const entries = n.entries.filter((e) => !e.removed);
            const object = n.type === 'object';
            if (!entries.length) return write(object ? '{}' : '[]');
            write(object ? '{' : '[');
            stack.push({ entries, at: 0, object, depth });
        } else if (n.type === 'boolean') write(String(n.value));
        else write(n.type === 'null' ? 'null' : n.raw);
    };
    value(root, 0);
    while (stack.length && length <= max) {
        const frame = stack[stack.length - 1];
        if (frame.at === frame.entries.length) {
            stack.pop();
            write(line(frame.depth) + (frame.object ? '}' : ']'));
            continue;
        }
        const entry = frame.entries[frame.at++];
        if (frame.at > 1) write(!indent && space ? ', ' : ',');
        write(line(frame.depth + 1));
        if (frame.object) write(`${entry.key}${space ? ': ' : ':'}`);
        value(entry.value, frame.depth + 1);
    }
    const text = out.join('');
    return length > max ? `${text.slice(0, max)}…` : text;
}

const sameText = (a: string, b: string) => a === b || (a !== '' && b !== '' && decode(a) === decode(b));

/** Whether two documents hold the same thing: order and number text count, how a string is escaped doesn't */
export function same(a: JsonNode, b: JsonNode): boolean {
    const todo: [JsonNode, JsonNode][] = [[a, b]];
    while (todo.length) {
        const [x, y] = todo.pop()!;
        if (x === y) continue;
        if (x.type !== y.type) return false;
        if (x.type === 'string') {
            if (!sameText(x.raw, (y as typeof x).raw)) return false;
        } else if (x.type === 'number') {
            if (x.raw !== (y as typeof x).raw) return false;
        } else if (x.type === 'boolean') {
            if (x.value !== (y as typeof x).value) return false;
        } else if (isContainer(x)) {
            const other = (y as JsonContainer).entries;
            if (x.entries.length !== other.length) return false;
            for (let i = 0; i < other.length; i++) {
                const e = x.entries[i];
                const f = other[i];
                if (e === f) continue;
                if (!!e.removed !== !!f.removed || !sameText(e.key, f.key)) return false;
                todo.push([e.value, f.value]);
            }
        }
    }
    return true;
}

// Past this many comparisons, list items are paired by position instead of searched for
const LCS_LIMIT = 250_000;

/** For each entry of `a`, the index in `b` it became (or -1): objects by key, lists by what stayed the same */
function partners(a: JsonEntry[], b: JsonEntry[], list: boolean): number[] {
    const to = new Array<number>(a.length).fill(-1);
    if (!list) {
        // The nth “x” pairs with the nth “x”, so duplicate keys stay apart
        const at = new Map<string, number[]>();
        b.forEach((e, j) => {
            const k = decode(e.key);
            const found = at.get(k);
            if (found) found.push(j);
            else at.set(k, [j]);
        });
        const used = new Map<string, number>();
        a.forEach((e, i) => {
            const k = decode(e.key);
            const n = used.get(k) ?? 0;
            const j = at.get(k)?.[n];
            if (j !== undefined) {
                to[i] = j;
                used.set(k, n + 1);
            }
        });
        return to;
    }
    let start = 0;
    while (start < a.length && start < b.length && same(a[start].value, b[start].value)) to[start] = start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && same(a[endA - 1].value, b[endB - 1].value)) to[--endA] = --endB;
    const n = endA - start;
    const m = endB - start;
    const anchors: [number, number][] = [];
    if (n && m && n * m <= LCS_LIMIT) {
        const width = m + 1;
        const best = new Int32Array((n + 1) * width);
        const equal = new Uint8Array(n * m);
        for (let i = n - 1; i >= 0; i--)
            for (let j = m - 1; j >= 0; j--) {
                const eq = same(a[start + i].value, b[start + j].value);
                equal[i * m + j] = eq ? 1 : 0;
                best[i * width + j] = eq ? best[(i + 1) * width + j + 1] + 1 : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
            }
        for (let i = 0, j = 0; i < n && j < m;) {
            if (equal[i * m + j]) anchors.push([start + i++, start + j++]);
            else if (best[(i + 1) * width + j] >= best[i * width + j + 1]) i++;
            else j++;
        }
    }
    // Between what stayed the same, items pair by position: one edited rather than removed and added
    let i = start;
    let j = start;
    for (const [x, y] of [...anchors, [endA, endB] as [number, number]]) {
        while (i < x && j < y) to[i++] = j++;
        if (x < endA) to[x] = y;
        i = x + 1;
        j = y + 1;
    }
    return to;
}

/** Both sides' entries in one reading order: [before, after], with one side missing when added or removed */
function align(a: JsonEntry[], b: JsonEntry[], list: boolean): [JsonEntry | undefined, JsonEntry | undefined][] {
    const to = partners(a, b, list);
    const from = new Map<number, number>();
    to.forEach((j, i) => j >= 0 && from.set(j, i));
    const out: [JsonEntry | undefined, JsonEntry | undefined][] = [];
    let next = 0;
    const removedBefore = (end: number) => {
        for (; next < end; next++) if (to[next] < 0) out.push([a[next], undefined]);
    };
    b.forEach((entry, j) => {
        const i = from.get(j);
        if (i !== undefined) removedBefore(i);
        out.push([i === undefined ? undefined : a[i], entry]);
    });
    removedBefore(a.length);
    return out;
}

export type JsonChange = { path: string; from?: string; to?: string };

export const joinPath = (path: string, key: string, index: number) => {
    if (!key) return `${path}[${index}]`;
    const name = decode(key);
    if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name)) return `${path}[${key}]`;
    return path ? `${path}.${name}` : name;
};

// A value in a change line: enough to recognise it
const SHOWN = 120;

/** What differs from `a` to `b`, by path: `from` only is removed, `to` only is added. At most `limit` of them */
export function diff(a: JsonNode, b: JsonNode, limit = 100): { changes: JsonChange[]; more: boolean } {
    const changes: JsonChange[] = [];
    const show = (n: JsonNode) => serialize(n, PRETTY_INLINE, SHOWN);
    type Task = { path: string; a?: JsonNode; b?: JsonNode };
    const todo: Task[] = [{ path: '', a, b }];
    while (todo.length) {
        const { path, a: x, b: y } = todo.pop()!;
        if (x && y && same(x, y)) continue;
        if (x && y && isContainer(x) && x.type === y.type) {
            const list = x.type === 'list';
            const live = (n: JsonNode) => (n as JsonContainer).entries.filter((e) => !e.removed);
            const before = live(x);
            const after = live(y);
            const inner: Task[] = [];
            let i = 0;
            let j = 0;
            for (const [e, f] of align(before, after, list)) {
                const index = f ? j : i;
                if (e) i++;
                if (f) j++;
                inner.push({ path: joinPath(path, (f ?? e)!.key, index), a: e?.value, b: f?.value });
            }
            for (let k = inner.length - 1; k >= 0; k--) todo.push(inner[k]);
            continue;
        }
        if (changes.length === limit) return { changes, more: true };
        changes.push({ path, ...(x && { from: show(x) }), ...(y && { to: show(y) }) });
    }
    return { changes, more: false };
}
const PRETTY_INLINE: JsonStyle = { indent: '', space: true };

/**
 * A re-parsed document (from the text view) given the ids of the one it was edited from, so the fields
 * view can still tell what changed: unchanged parts become the original's, missing ones show as removed.
 * Changes `next`, which must be fresh from `parseJson`
 */
export function rebase(original: JsonNode, next: JsonNode): JsonNode {
    if (same(original, next)) return original;
    if (!isContainer(original) || original.type !== next.type) return next;
    const todo: [JsonContainer, JsonContainer][] = [[original, next as JsonContainer]];
    while (todo.length) {
        const [before, after] = todo.pop()!;
        after.entries = align(before.entries, after.entries, before.type === 'list').map(([e, f]) => {
            if (!f) return { ...e!, removed: true };
            if (!e) return f;
            f.id = e.id;
            if (same(e.value, f.value)) return sameText(e.key, f.key) ? e : { ...f, value: e.value };
            if (isContainer(e.value) && e.value.type === f.value.type) todo.push([e.value, f.value as JsonContainer]);
            return f;
        });
    }
    return next;
}

/** A deep copy with new ids, for Duplicate */
export function clone(node: JsonNode): JsonNode {
    if (!isContainer(node)) return node;
    const root: JsonContainer = { type: node.type, entries: [] };
    const todo: [JsonContainer, JsonContainer][] = [[node, root]];
    while (todo.length) {
        const [from, to] = todo.pop()!;
        for (const e of from.entries) {
            if (e.removed) continue;
            let value = e.value;
            if (isContainer(value)) {
                value = { type: value.type, entries: [] };
                todo.push([e.value as JsonContainer, value]);
            }
            to.entries.push({ id: nextId(), key: e.key, value });
        }
    }
    return root;
}

/** A short look at a value for a message: “hello”, but not a whole paragraph */
const brief = (text: string) => `“${text.length > 24 ? `${text.slice(0, 24)}…` : text}”`;

/** A scalar's text: what a string says, a number's digits, true or false; nothing for null and containers */
const textOf = (node: JsonNode) =>
    node.type === 'string' ? decode(node.raw) : node.type === 'number' ? node.raw : node.type === 'boolean' ? String(node.value) : '';

/** A value as a message names it: what it says, or what it is */
const describe = (node: JsonNode) =>
    node.type === 'string'
        ? node.raw === '""'
            ? 'Empty text'
            : brief(textOf(node))
        : node.type === 'null'
          ? 'null'
          : isContainer(node)
            ? `This ${node.type === 'list' ? 'list' : 'object'}`
            : textOf(node);

/**
 * The value as another type, when that loses nothing: a number or true/false only from text that reads as one, an
 * object or list only from something with nothing in it, text from anything. Otherwise why not, for the person
 */
export function convert(node: JsonNode, type: JsonNode['type']): { ok: true; node: JsonNode } | { ok: false; message: string } {
    const ok = (next: JsonNode) => ({ ok: true as const, node: next });
    const no = (message: string) => ({ ok: false as const, message });
    if (node.type === type) return ok(node);
    const entries = isContainer(node) ? node.entries.filter((e) => !e.removed) : [];
    const text = textOf(node);
    if (type === 'string') return ok({ type, raw: encode(isContainer(node) ? serialize(node, COMPACT) : text) });
    if (type === 'null') return ok({ type });
    if (type === 'number') {
        if (node.type === 'string' && isNumber(text.trim())) return ok({ type, raw: text.trim() });
        return node.type === 'null' ? ok({ type, raw: '0' }) : no(`${describe(node)} isn’t a number`);
    }
    if (type === 'boolean') {
        if (node.type === 'string' && (text === 'true' || text === 'false')) return ok({ type, value: text === 'true' });
        return node.type === 'null' ? ok({ type, value: false }) : no(`${describe(node)} isn’t true or false`);
    }
    // An object or a list: from the other one, keeping what is in it, or from nothing
    if (isContainer(node)) return ok({ type, entries: entries.map((e, i) => ({ ...e, key: type === 'list' ? '' : e.key || encode(String(i)) })) });
    if (node.type === 'null' || text === '') return ok({ type, entries: [] });
    return no(`${describe(node)} can’t become ${type === 'list' ? 'a list' : 'an object'} without losing it`);
}

/** What text typed into a new field means: a number, true, false or null when it reads as one, else the text */
export function inferred(text: string): JsonNode {
    const t = text.trim();
    if (t === 'true' || t === 'false') return { type: 'boolean', value: t === 'true' };
    if (t === 'null') return { type: 'null' };
    if (t !== '' && isNumber(t)) return { type: 'number', raw: t };
    return { type: 'string', raw: encode(text) };
}

/** `node` with the text of the entries in `ids` read as what it says (see `inferred`); other nodes are kept as they are */
export function inferTypes(node: JsonNode, ids: ReadonlySet<number>): JsonNode {
    if (!ids.size || !isContainer(node)) return node;
    let changed = false;
    const entries = node.entries.map((e) => {
        const typed = ids.has(e.id) && e.value.type === 'string' ? inferred(decode(e.value.raw)) : e.value;
        const value = inferTypes(typed, ids);
        if (value === e.value) return e;
        changed = true;
        return { ...e, value };
    });
    return changed ? { ...node, entries } : node;
}

/** An entry's ancestors, nearest first */
export type Trail = { id: number; up: Trail } | undefined;

/** Every entry at any depth, in no particular order; removed ones and what's inside them are skipped */
export function walk(root: JsonNode, visit: (entry: JsonEntry, up: Trail) => void) {
    const todo: [JsonNode, Trail][] = [[root, undefined]];
    while (todo.length) {
        const [node, up] = todo.pop()!;
        if (!isContainer(node)) continue;
        for (const e of node.entries) {
            if (e.removed) continue;
            visit(e, up);
            if (isContainer(e.value)) todo.push([e.value, { id: e.id, up }]);
        }
    }
}

/** What stops a document from being written: a number that isn't one, or how many keys repeat in their object */
export function problems(root: JsonNode): { badNumber: boolean; duplicates: number } {
    let badNumber = root.type === 'number' && !isNumber(root.raw);
    let duplicates = 0;
    const todo: JsonNode[] = [root];
    while (todo.length) {
        const node = todo.pop()!;
        if (!isContainer(node)) continue;
        const seen = node.type === 'object' ? new Set<string>() : undefined;
        for (const e of node.entries) {
            if (e.removed) continue;
            if (seen) {
                const key = decode(e.key);
                if (seen.has(key)) duplicates++;
                else seen.add(key);
            }
            if (e.value.type === 'number') badNumber ||= !isNumber(e.value.raw);
            else if (isContainer(e.value)) todo.push(e.value);
        }
    }
    return { badNumber, duplicates };
}

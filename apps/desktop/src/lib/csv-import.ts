import type { ImportColumn, ImportRow, NullKind, NullRule } from '@/bindings';

/** Past this many rows the import is warned about: it is all or nothing, on one connection held the whole time */
export const BIG_IMPORT_ROWS = 1_000_000;

/** The choices for what counts as NULL; an empty cell is the default */
export const NULL_CHOICES: { kind: NullKind; label: string }[] = [
    { kind: 'empty', label: 'An empty cell' },
    { kind: 'word', label: 'The word NULL' },
    { kind: 'custom', label: 'Other text…' },
    { kind: 'never', label: 'Nothing' },
];

/** The rule for a choice; only “other text” carries its text */
export const nullRule = (kind: NullKind, text: string): NullRule => ({ kind, text: kind === 'custom' ? text : '' });

/** A custom NULL text can't be empty: that is the first choice */
export const nullRuleError = (rule: NullRule) => (rule.kind === 'custom' && rule.text === '' ? 'Type the text that stands for NULL.' : undefined);

/** The columns a file column may be matched to: the database fills in generated ones */
export const importable = (columns: ImportColumn[]) => columns.filter((c) => !c.generated);

/** One file column's target changed (null: skipped) */
export const withMapping = (mapping: (string | null)[], at: number, to: string | null) => mapping.map((m, i) => (i === at ? to : m));

/** A column the table needs a value for: NOT NULL, no default (and, being importable, not generated) */
export const isRequired = (column: ImportColumn) => !column.nullable && !column.hasDefault;

/** Columns the table needs a value for that no file column goes to: these block the import */
export function missingRequired(columns: ImportColumn[], mapping: (string | null)[]) {
    const used = new Set(mapping);
    return importable(columns)
        .filter((c) => isRequired(c) && !used.has(c.name))
        .map((c) => c.name);
}

/** Said when columns the table needs get nothing from the file */
export const missingMessage = (missing: string[]) =>
    `${list(missing)} can’t be empty and has no default. Match a column of the file to ${missing.length === 1 ? 'it' : 'them'}.`;

/** Said when file columns share a table column */
export const doubledMessage = (twice: string[]) => `More than one column of the file goes to ${list(twice)}. Skip all but one.`;

/** Table columns that more than one file column goes to: one would overwrite the other, so this blocks the import */
export function doubled(mapping: (string | null)[]) {
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const m of mapping) if (m !== null) (seen.has(m) ? twice : seen).add(m);
    return [...twice];
}

/** A mapping that names a column the table doesn't have or can't take (the table changed under the dialog) is cleared */
export function validMapping(columns: ImportColumn[], mapping: (string | null)[]) {
    const names = new Set(importable(columns).map((c) => c.name));
    return mapping.map((m) => (m !== null && names.has(m) ? m : null));
}

/**
 * The mapping once the file has been looked at again. A file with the same columns as before keeps what was matched
 * (by hand or not); another file takes the guess. `sameFile` is worked out before the mapping is stored, never in the
 * updater, which runs later
 */
export const nextMapping = (columns: ImportColumn[], prev: (string | null)[], guess: (string | null)[], sameFile: boolean) =>
    keepIfSame(prev, validMapping(columns, sameFile ? prev : guess));

/** `next`, or `prev` itself when it says the same, so what depends on the mapping isn't run again for nothing */
export const keepIfSame = (prev: (string | null)[], next: (string | null)[]) =>
    prev.length === next.length && prev.every((m, i) => m === next[i]) ? prev : next;

/** Whether nothing is mapped at all, which would import nothing */
export const nothingMapped = (mapping: (string | null)[]) => mapping.every((m) => m === null);

/** Why Import can't be pressed yet, in words; undefined when it can */
export function importBlocker(columns: ImportColumn[], mapping: (string | null)[], blockingProblems: number) {
    if (nothingMapped(mapping)) return 'Match at least one column of the file to a column of the table.';
    const twice = doubled(mapping);
    if (twice.length) return doubledMessage(twice);
    const missing = missingRequired(columns, mapping);
    if (missing.length) return missingMessage(missing);
    if (blockingProblems > 0)
        return `${blockingProblems.toLocaleString()} ${blockingProblems === 1 ? 'row has' : 'rows have'} a problem that stops the import. Fix the file or the options.`;
    return undefined;
}

/** “a”, “a” and “b”, “a”, “b” and “c” */
function list(names: string[]) {
    const quoted = names.map((n) => `“${n}”`);
    return quoted.length < 3 ? quoted.join(' and ') : `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
}

/** About how many rows the file holds, from its size and what the first rows weigh; null when there is nothing to go on */
export function estimateRows(fileBytes: number, firstRows: ImportRow[]) {
    if (!firstRows.length) return null;
    // Cells and one separator each, and the line ending
    const bytes = firstRows.reduce((sum, r) => sum + r.cells.reduce((n, c) => n + (c?.length ?? 0) + 1, 0) + 1, 0);
    return bytes > 0 ? Math.round(fileBytes / (bytes / firstRows.length)) : null;
}

/** The rows of the preview as they'll be sent: skipped columns left out, one cell per mapped column, in the file's order */
export function previewColumns(fileColumns: string[], mapping: (string | null)[]) {
    return mapping.flatMap((to, i) => (to === null ? [] : [{ from: i, to, name: fileColumns[i] }]));
}

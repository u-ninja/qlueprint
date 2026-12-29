import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MoreIcon, RefreshIcon } from '@/lib/icons';
import { save } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import {
    Menubar,
    MenubarContent,
    MenubarItem,
    MenubarLabel,
    MenubarMenu,
    MenubarRadioGroup,
    MenubarRadioItem,
    MenubarSeparator,
    MenubarSub,
    MenubarSubContent,
    MenubarSubTrigger,
    MenubarTrigger,
} from '@/components/ui/menubar';
import { Button } from '@/components/ui/button';
import { textWidth } from '@/lib/fonts';
import { cn, count } from '@/lib/utils';
import { errorMessage } from '@/stores/connections';
import { useExport, type WholeExport } from '@/stores/export';
import { exportKey } from '@/lib/runs';
import { runs } from '@/stores/query';
import type { RowFormat } from '@/bindings';

/** One format the grid's rows can be saved as */
type ExportFormat = { id: string; label: string; ext: string; text: () => string };

export type Limit = { value: number; options: { value: number; label: string }[]; onChange: (value: number) => void };

/**
 * Where a grid's toolbar goes: a place in the header row above it (beside the filter or the tabs), so there's
 * one row, and the pixels it has there. `views` are the header's own entries at the end of More
 */
export const ToolbarSlot = createContext<{ el: HTMLElement | null; room: number; views?: ReactNode }>({ el: null, room: 0 });

type Props = {
    /** Each only when the login may; a query result has none */
    onInsert?: () => void;
    /** A table tab's: stages a new column, for review */
    onAddColumn?: () => void;
    onDuplicate?: () => void;
    /** `restore` when the selected rows are already staged for deletion */
    onDelete?: () => void;
    restore?: boolean;
    /** `blocked` says why a refresh isn't possible, when it isn't */
    refresh?: { run: () => void; busy: boolean; blocked?: string };
    limit?: Limit;
    /** Whole rows are selected: Delete and Duplicate take the place of Add row and Export */
    rowsPicked?: boolean;
    formats: ExportFormat[];
    /** What the export covers, e.g. "1,000 loaded rows" */
    scope: string;
    /** A table tab's: the whole table can be written straight to a file, not just the loaded rows */
    whole?: WholeExport;
    /** A table tab's: opens the CSV import for its table */
    onImport?: () => void;
    fileName: string;
    onError: (message: string) => void;
};

function ToolButton(props: Omit<ComponentProps<typeof Button>, 'variant' | 'size'>) {
    return <Button type="button" variant="ghost" className="px-2" {...props} />;
}

/** One button and the menu it opens. A menubar of one, for its menus; to a screen reader, a plain button */
function Menu({ trigger, children }: { trigger: ReactNode; children: ReactNode }) {
    return (
        <Menubar role="presentation" className="h-auto border-0 p-0">
            <MenubarMenu>
                <MenubarTrigger asChild role="button">
                    {trigger}
                </MenubarTrigger>
                <MenubarContent align="end" alignOffset={0} sideOffset={4} className="min-w-44">
                    {children}
                </MenubarContent>
            </MenubarMenu>
        </Menubar>
    );
}

/** What a whole-table export can write; INSERTs go to the table it came from */
const WHOLE_FORMATS: { format: RowFormat; ext: string; label: string }[] = [
    { format: 'csv', ext: 'csv', label: 'CSV' },
    { format: 'json', ext: 'json', label: 'JSON' },
    { format: 'sql', ext: 'sql', label: 'INSERT statements' },
];

/** A button's width with its word, in the chosen font */
const widthOf = (label: string) => Math.ceil(textWidth(`500 14px ${document.documentElement.style.getPropertyValue('--font-ui')}`, label)) + 18;

/** One row: change rows, export and reload; what doesn't fit, and the rarer things, are in More */
export function GridToolbar(props: Props) {
    const { onInsert, onAddColumn, onDuplicate, onDelete, restore, refresh, limit, rowsPicked, formats, scope, whole, onImport, fileName, onError } =
        props;
    const { el, room, views } = useContext(ToolbarSlot);
    const exporting = useExport((s) => (whole && s.current.key === whole.key ? s.current : null));
    const running = useExport(() => !!whole && runs.running(exportKey(whole.key)));
    const stopping = useExport(() => !!whole && runs.stopping(exportKey(whole.key)));
    const startExport = useExport((s) => s.start);
    const stopExport = useExport((s) => s.stop);
    if (!el) return null;

    async function exportAs(format: ExportFormat) {
        try {
            const path = await save({ defaultPath: `${fileName}.${format.ext}`, filters: [{ name: format.label, extensions: [format.ext] }] });
            if (path) await writeTextFile(path, format.text());
        } catch (error) {
            onError(`Export failed: ${errorMessage(error)}`);
        }
    }

    const loadedItems = formats.map((f) => (
        <MenubarItem key={f.id} onSelect={() => void exportAs(f)}>
            {f.label}
        </MenubarItem>
    ));
    const exportItems = whole ? (
        <>
            <MenubarLabel className="text-xs font-normal text-fg3">Loaded: {scope}</MenubarLabel>
            {loadedItems}
            <MenubarSeparator />
            <MenubarLabel className="text-xs font-normal text-fg3">Every row in the table</MenubarLabel>
            {WHOLE_FORMATS.map((f) => (
                <MenubarItem key={f.format} disabled={running} onSelect={() => void startExport(whole, f.format, f.ext, f.label)}>
                    {f.label}…
                </MenubarItem>
            ))}
        </>
    ) : (
        loadedItems
    );
    const picked = !!rowsPicked && !!(onDelete || onDuplicate);
    const remove = onDelete && {
        key: 'delete',
        label: restore ? 'Restore' : 'Delete',
        name: restore ? 'Restore rows' : 'Delete rows',
        title: restore ? 'Take back the delete' : 'Delete the selected rows, staged until you save',
        run: onDelete,
    };
    const duplicate = onDuplicate && {
        key: 'duplicate',
        label: 'Duplicate',
        name: 'Duplicate rows',
        title: 'Add copies of the selected rows',
        run: onDuplicate,
    };
    const insert = onInsert && { key: 'insert', label: 'Add row', name: 'Add row', title: 'Add a row, staged until you save', run: onInsert };
    const exportAction = formats.length
        ? { key: 'export', label: 'Export', name: 'Export data', title: `Save ${scope} to a file`, run: undefined }
        : undefined;
    // What may stand in the row, most wanted first; the rest of it, then what never does, goes to More
    const wanted = (picked ? [remove, duplicate] : [insert, exportAction]).filter((a) => !!a);
    let left = room - (refresh ? 30 : 0) - 30;
    const inline = wanted.filter((a) => (left -= widthOf(a.label) + 2) >= 0);
    const more = [remove, duplicate, insert].filter((a) => !!a && !inline.includes(a));
    const exportInMore = !!exportAction && !inline.includes(exportAction);

    return createPortal(
        <div role="toolbar" aria-label="Rows" className="flex items-center gap-0.5">
            {exporting && (running || exporting.error || exporting.done || exporting.stopped) && (
                <>
                    <span
                        role="status"
                        className={cn('max-w-64 truncate px-1 text-xs whitespace-nowrap text-fg3', !running && exporting.error && 'text-danger')}
                        title={exporting.error ?? exporting.done ?? exporting.stopped ?? undefined}
                    >
                        {running
                            ? `${stopping ? 'Stopping' : 'Exporting'}: ${count(exporting.rows, 'row')} written`
                            : (exporting.error ?? exporting.stopped ?? exporting.done)}
                    </span>
                    {running && (
                        <ToolButton onClick={stopExport} disabled={stopping} aria-label="Stop the export">
                            {stopping ? 'Stopping…' : 'Stop'}
                        </ToolButton>
                    )}
                </>
            )}
            {inline.map((a) =>
                a.key === 'export' ? (
                    <Menu
                        key={a.key}
                        trigger={
                            <ToolButton aria-label={a.name} title={a.title}>
                                {a.label}
                            </ToolButton>
                        }
                    >
                        {!whole && <MenubarLabel className="text-xs font-normal text-fg3">Export {scope}</MenubarLabel>}
                        {exportItems}
                    </Menu>
                ) : (
                    <ToolButton key={a.key} aria-label={a.name} title={a.title} onClick={a.run}>
                        {a.label}
                    </ToolButton>
                ),
            )}
            {refresh && (
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Refresh"
                    title={refresh.blocked ?? 'Run it again'}
                    onClick={refresh.run}
                    disabled={refresh.busy || !!refresh.blocked}
                >
                    <RefreshIcon className={cn(refresh.busy && 'animate-spin')} aria-hidden />
                </Button>
            )}
            {(more.length > 0 || exportInMore || onAddColumn || onImport || limit || views) && (
                <Menu
                    trigger={
                        <Button type="button" variant="ghost" size="icon" data-more aria-label="More" title="More">
                            <MoreIcon aria-hidden />
                        </Button>
                    }
                >
                    {more.map(
                        (a) =>
                            a && (
                                <MenubarItem key={a.key} onSelect={a.run}>
                                    {a.name}
                                </MenubarItem>
                            ),
                    )}
                    {exportInMore && (
                        <MenubarSub>
                            <MenubarSubTrigger>{whole ? 'Export' : `Export ${scope}`}</MenubarSubTrigger>
                            <MenubarSubContent>{exportItems}</MenubarSubContent>
                        </MenubarSub>
                    )}
                    {onAddColumn && <MenubarItem onSelect={onAddColumn}>Add column…</MenubarItem>}
                    {onImport && <MenubarItem onSelect={onImport}>Import CSV…</MenubarItem>}
                    {limit && (
                        <MenubarSub>
                            <MenubarSubTrigger>Rows to load</MenubarSubTrigger>
                            <MenubarSubContent>
                                <MenubarRadioGroup value={String(limit.value)} onValueChange={(v) => limit.onChange(Number(v))}>
                                    {limit.options.map((o) => (
                                        <MenubarRadioItem key={o.value} value={String(o.value)}>
                                            {o.label}
                                        </MenubarRadioItem>
                                    ))}
                                </MenubarRadioGroup>
                            </MenubarSubContent>
                        </MenubarSub>
                    )}
                    {views && (
                        <>
                            <MenubarSeparator />
                            {views}
                        </>
                    )}
                </Menu>
            )}
        </div>,
        el,
    );
}

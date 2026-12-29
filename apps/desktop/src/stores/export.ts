import { create } from 'zustand';
import { save } from '@tauri-apps/plugin-dialog';
import { commands, events, type RowFormat } from '@/bindings';
import { count } from '@/lib/utils';
import { elapsedText, exportKey, idle, isStopped, type RunState } from '@/lib/runs';
import { errorMessage } from './connections';
import { runs } from './query';

/** What to write: one statement, run again on the server and streamed to a file, so it isn't limited to the loaded rows */
export type WholeExport = {
    /** The grid it belongs to (a tab id): only that grid shows the export's progress */
    key: string;
    connectionId: string;
    database: string | null;
    sql: string;
    /** Qualified and quoted: the INSERTs' target */
    table: string;
    fileName: string;
};

/** What the last export of a grid left: its progress, and how it ended. Whether one is running is `runs`' to say */
export type ExportState = RunState & {
    key: string;
    rows: number;
    done: string | null;
    error: string | null;
};

const fresh = (key: string, change: Partial<ExportState> = {}): ExportState => ({ ...idle, key, rows: 0, done: null, error: null, ...change });

export const useExport = create<{
    current: ExportState;
    start: (whole: WholeExport, format: RowFormat, ext: string, label: string) => Promise<void>;
    stop: () => void;
}>()((set, get) => {
    const patch = (key: string, change: Partial<ExportState>) => set((s) => (s.current.key === key ? { current: { ...s.current, ...change } } : s));
    return {
        current: fresh(''),
        start: async (whole, format, ext, label) => {
            const { key } = whole;
            // One at a time: the file dialog and the server's work are not something to stack up
            if (runs.running(exportKey(get().current.key))) return;
            let path: string | null;
            try {
                path = await save({ defaultPath: `${whole.fileName}.${ext}`, filters: [{ name: label, extensions: [ext] }] });
            } catch (error) {
                set({ current: fresh(key, { error: `Export failed: ${errorMessage(error)}` }) });
                return;
            }
            if (!path) return;
            const runId = runs.start(exportKey(key));
            set({ current: fresh(key) });
            const unlisten = await events.exportProgress.listen(({ payload }) => {
                if (payload.runId === runId) patch(key, { rows: payload.rows });
            });
            try {
                const done = await commands.exportQuery(runId, {
                    id: whole.connectionId,
                    database: whole.database,
                    sql: whole.sql,
                    format,
                    path,
                    table: format === 'sql' ? whole.table : null,
                });
                patch(key, { done: `Exported ${count(done.rows, 'row')} in ${elapsedText(done.elapsedMs)}` });
            } catch (error) {
                // A stopped export leaves the file as it was, so there is nothing to clean up
                if (isStopped(error)) patch(key, { stopped: 'Export stopped. The file was left as it was.' });
                else patch(key, { error: `Export failed: ${errorMessage(error)}` });
            } finally {
                unlisten();
                runs.end(exportKey(key), runId);
                // Nothing in the state changed, but "running" did
                patch(key, {});
            }
        },
        stop: () => {
            const { key } = get().current;
            if (!runs.running(exportKey(key)) || runs.stopping(exportKey(key))) return;
            runs.stop(exportKey(key));
            patch(key, {});
        },
    };
});

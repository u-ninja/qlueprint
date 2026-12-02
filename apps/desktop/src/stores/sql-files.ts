import { open, save } from '@tauri-apps/plugin-dialog';
import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs';
import { errorMessage } from '@/stores/connections';
import { currentQuery, useQuery } from '@/stores/query';
import { isTauri } from '@/lib/utils';
import { useUi } from '@/stores/ui';

const sqlFilter = [{ name: 'SQL files', extensions: ['sql'] }];
// Dialog grants last only for this process, not for persisted paths.
const grantedPaths = new Set<string>();
const saves = new Map<string, Promise<boolean>>();

export const isSavingSqlFile = (id: string) => saves.has(id);

function titleFromPath(path: string) {
    const parts = path.split(/[\\/]/);
    return parts[parts.length - 1] || 'Query.sql';
}

export async function openSqlFile() {
    const query = useQuery.getState();
    const revision = query.workspaceRevision;
    query.setFileError(null);
    if (!isTauri) {
        query.setFileError('Opening SQL files is available in the desktop app.');
        return;
    }

    try {
        const path = await open({ multiple: false, filters: sqlFilter });
        if (!path) return;
        grantedPaths.add(path);
        if (useQuery.getState().workspaceRevision !== revision) return;
        const sql = await readTextFile(path);
        if (useQuery.getState().workspaceRevision !== revision) return;
        useQuery.getState().openQuery({ title: titleFromPath(path), sql, filePath: path });
    } catch (error) {
        useQuery.getState().setFileError(`Couldn’t open SQL file: ${errorMessage(error)}`);
    }
}

export function saveSqlFile(id = currentQuery(useQuery.getState()).id): Promise<boolean> {
    const existing = saves.get(id);
    if (existing) return existing;
    const pending = saveSqlFileOnce(id);
    saves.set(id, pending);
    void pending.finally(() => {
        if (saves.get(id) === pending) saves.delete(id);
    });
    return pending;
}

async function saveSqlFileOnce(id: string): Promise<boolean> {
    const query = useQuery.getState();
    const workspace = useUi.getState().workspace;
    const revision = query.workspaceRevision;
    query.setFileError(null);
    if (!isTauri) {
        query.setFileError('Saving SQL files is available in the desktop app.');
        return false;
    }

    const tab = query.queries.find((candidate) => candidate.id === id);
    if (!tab) return false;

    try {
        const alreadyFileBacked = tab.filePath !== null;
        const path =
            (tab.filePath && grantedPaths.has(tab.filePath) ? tab.filePath : null) ??
            (await save({
                defaultPath: tab.filePath ?? (tab.title.toLowerCase().endsWith('.sql') ? tab.title : `${tab.title}.sql`),
                filters: sqlFilter,
            }));
        if (!path) return false;
        grantedPaths.add(path);

        if (useQuery.getState().workspaceRevision !== revision) return false;
        const current = useQuery.getState().queries.find((candidate) => candidate.id === id);
        if (!current) return false;
        await writeTextFile(path, current.sql);
        useQuery
            .getState()
            .markFileSaved(workspace, id, path, current.sql, !alreadyFileBacked || path !== tab.filePath ? titleFromPath(path) : undefined);
        return true;
    } catch (error) {
        useQuery.getState().setFileError(`Couldn’t save SQL file: ${errorMessage(error)}`);
        return false;
    }
}

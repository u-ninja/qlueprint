// Run with: node --test tests/sql-files.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';

const storage = new Map();
globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
};
globalThis.window = { addEventListener() {} };
globalThis.fileMocks = {};

const mocks = {
    '@tauri-apps/plugin-dialog':
        'export const open = (...args) => globalThis.fileMocks.open(...args); export const save = (...args) => globalThis.fileMocks.save(...args);',
    '@tauri-apps/plugin-fs':
        'export const readTextFile = (...args) => globalThis.fileMocks.read(...args); export const writeTextFile = (...args) => globalThis.fileMocks.write(...args);',
    '@/lib/utils': 'export const isTauri = true; export const count = () => "";',
    '@/bindings': 'export const commands = { runQuery: (_runId, ...args) => globalThis.queryMock(...args) };',
    './connections':
        'export const errorMessage = (e) => String(e); export const useConnections = { getState: () => ({ saved: [], connections: globalThis.connectionMocks ?? [] }) };',
    '@/stores/connections': 'export const errorMessage = (e) => String(e);',
    '@/lib/column-filter': 'export const filterSql = () => "";',
    '@/lib/sql-quote': 'export const quoteName = () => ""; export const sqlValue = () => "";',
    '@/lib/table-details': 'export const tableKey = () => "";',
    '@/lib/columns': 'export const sourceTable = () => null;',
    '@/lib/row-copy': 'export const rowsAsInsert = () => "";',
    '@/lib/sql-lint': 'export const markAccepted = () => {}; export const splitStatements = () => [];',
    './history': 'export const useHistory = { getState: () => ({ addEntry: (entry) => globalThis.historyMock?.(entry) }) };',
    './ui': 'import { create } from "zustand"; export const useUi = create(() => ({ workspace: "local", shown: {}, show: () => {} })); export const inShownWorkspace = () => true;',
    '@/stores/ui': 'export { useUi } from "./ui";',
};
// Both UI imports must resolve to the same mocked module.
mocks['@/stores/ui'] = mocks['./ui'];
const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true },
    ssr: { noExternal: ['@tauri-apps/plugin-dialog', '@tauri-apps/plugin-fs'] },
    resolve: { alias: { '@': path.resolve('src') } },
    plugins: [
        {
            name: 'sql-file-test-mocks',
            enforce: 'pre',
            resolveId(id) {
                if (id === '@/stores/ui' || id.endsWith('/stores/ui') || id.endsWith('/stores/ui.ts')) return '\0mock:./ui';
                if (id.endsWith('/stores/connections') || id.endsWith('/stores/connections.ts')) return '\0mock:./connections';
                if (id.endsWith('/lib/utils') || id.endsWith('/lib/utils.ts')) return '\0mock:@/lib/utils';
                if (id.endsWith('/bindings') || id.endsWith('/bindings.ts')) return '\0mock:@/bindings';
                for (const key of Object.keys(mocks)) {
                    if (key.startsWith('@/lib/') && (id.endsWith(key.slice(1)) || id.endsWith(`${key.slice(1)}.ts`))) return `\0mock:${key}`;
                }
                if (id in mocks) return `\0mock:${id}`;
            },
            load(id) {
                if (id.startsWith('\0mock:')) return mocks[id.slice(6)];
            },
        },
    ],
});
after(() => server.close());
const { useQuery, isDirty } = await server.ssrLoadModule('/src/stores/query.ts');
const { saveSqlFile, openSqlFile } = await server.ssrLoadModule('/src/stores/sql-files.ts');
let serial = 0;
function setup() {
    useQuery.setState({ queries: [], tables: [], graphs: [], currentQuery: '', activeTab: '', closing: [], parked: {} });
    const workspace = `workspace-${++serial}`;
    useQuery.getState().switchWorkspace(workspace);
    globalThis.fileMocks = {
        open: async () => null,
        save: async () => null,
        read: async () => '',
        write: async () => {},
    };
}
function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((ok, fail) => {
        resolve = ok;
        reject = fail;
    });
    return { promise, resolve, reject };
}
function dirtyFile(filePath) {
    const id = useQuery.getState().openQuery({ sql: 'old', filePath });
    useQuery.getState().setSql('new');
    return id;
}

test('rerunning history ignores a stale editor selection and does not report capped rows as a total', async () => {
    setup();
    globalThis.connectionMocks = [{ id: 'db', savedId: 'db', label: 'Database', database: 'main' }];
    const calls = [];
    const entries = [];
    globalThis.queryMock = async (...args) => {
        calls.push(args);
        return { columns: [{}], rows: [], rowsAffected: 1000, capped: true, truncated: true, elapsedMs: 1, earlier: [] };
    };
    globalThis.historyMock = (entry) => entries.push(entry);
    useQuery.getState().openQuery({ sql: 'SELECT history', connectionId: 'db' });
    useQuery.getState().setReadSelection(() => 'DELETE FROM previous_tab');
    await useQuery.getState().run('SELECT history');
    assert.equal(calls[0][1], 'SELECT history');
    assert.equal(entries[0].rows, null);
    globalThis.connectionMocks = [];
    globalThis.historyMock = undefined;
    useQuery.getState().setReadSelection(() => '');
});

test('close Save writes the selected restored path, cancel and errors keep the tab dirty', async () => {
    setup();
    const id = dirtyFile('/restored.sql');
    const writes = [];
    globalThis.fileMocks.save = async ({ defaultPath }) => {
        assert.equal(defaultPath, '/restored.sql');
        return null;
    };
    useQuery.getState().requestClose([id]);
    await useQuery.getState().finishClose(true);
    assert.equal(isDirty(useQuery.getState().queries[0]), true);
    globalThis.fileMocks.save = async () => '/restored.sql';
    globalThis.fileMocks.write = async () => {
        throw Error('disk failed');
    };
    useQuery.getState().requestClose([id]);
    await useQuery.getState().finishClose(true);
    assert.equal(isDirty(useQuery.getState().queries[0]), true);
    assert.match(useQuery.getState().fileError, /disk failed/);
    globalThis.fileMocks.write = async (...args) => writes.push(args);
    useQuery.getState().requestClose([id]);
    await useQuery.getState().finishClose(true);
    assert.deepEqual(writes, [['/restored.sql', 'new']]);
    assert.equal(useQuery.getState().queries.length, 0);
});

test('draft close Save remains a persisted draft without a file dialog', async () => {
    setup();
    useQuery.getState().newQuery();
    const id = useQuery.getState().currentQuery;
    useQuery.getState().setSql('draft');
    globalThis.fileMocks.save = async () => {
        throw Error('unexpected dialog');
    };
    useQuery.getState().requestClose([id]);
    await useQuery.getState().finishClose(true);
    assert.equal(useQuery.getState().queries.length, 0);
    assert.equal(useQuery.getState().fileError, null);
});

test('edits during a write remain dirty and prevent close; concurrent saves share the write', async () => {
    setup();
    const id = dirtyFile('/concurrent.sql');
    globalThis.fileMocks.save = async () => '/concurrent.sql';
    const write = deferred();
    let calls = 0;
    globalThis.fileMocks.write = async () => {
        calls++;
        await write.promise;
    };
    useQuery.getState().requestClose([id]);
    const closing = useQuery.getState().finishClose(true);
    await Promise.resolve();
    const concurrent = saveSqlFile(id);
    useQuery.getState().setSql('newer');
    write.resolve();
    await Promise.all([closing, concurrent]);
    assert.equal(calls, 1);
    assert.equal(useQuery.getState().queries[0].saved, 'new');
    assert.equal(useQuery.getState().queries[0].sql, 'newer');
    assert.equal(isDirty(useQuery.getState().queries[0]), true);
});

test('workspace switches before a dialog finishes cancel the write and close', async () => {
    setup();
    const id = dirtyFile('/dialog.sql');
    const dialog = deferred();
    globalThis.fileMocks.save = () => dialog.promise;
    let writes = 0;
    globalThis.fileMocks.write = async () => {
        writes++;
    };
    useQuery.getState().requestClose([id]);
    const closing = useQuery.getState().finishClose(true);
    useQuery.getState().switchWorkspace('other');
    dialog.resolve('/dialog.sql');
    await closing;
    assert.equal(writes, 0);
    useQuery.getState().switchWorkspace(`workspace-${serial}`);
    assert.equal(isDirty(useQuery.getState().queries[0]), true);
});

test('workspace switches during write update only the original parked tab and never close it', async () => {
    setup();
    const workspace = `workspace-${serial}`;
    const id = dirtyFile('/parked.sql');
    globalThis.fileMocks.save = async () => '/parked.sql';
    const write = deferred();
    const started = deferred();
    globalThis.fileMocks.write = async () => {
        started.resolve();
        await write.promise;
    };
    useQuery.getState().requestClose([id]);
    const closing = useQuery.getState().finishClose(true);
    await started.promise;
    useQuery.getState().switchWorkspace('other');
    const other = useQuery.getState().openQuery({ sql: 'other' });
    write.resolve();
    await closing;
    assert.equal(useQuery.getState().queries[0].id, other);
    useQuery.getState().switchWorkspace(workspace);
    assert.equal(useQuery.getState().queries[0].id, id);
    assert.equal(useQuery.getState().queries[0].saved, 'new');
});

test('opening a file does not create a tab in a different workspace', async () => {
    setup();
    const dialog = deferred();
    globalThis.fileMocks.open = () => dialog.promise;
    const opening = openSqlFile();
    useQuery.getState().switchWorkspace('other');
    dialog.resolve('/opened.sql');
    await opening;
    assert.equal(useQuery.getState().queries.length, 0);
});

test('persisted file tabs rehydrate and request fresh access before saving', async () => {
    setup();
    storage.set(
        'qc-query',
        JSON.stringify({
            version: 2,
            state: {
                workspace: `workspace-${serial}`,
                currentQuery: 'restored',
                queries: [{ id: 'restored', title: 'empty.sql', saved: '', filePath: '/restart.sql', connectionId: null, database: null }],
            },
        }),
    );
    await useQuery.persist.rehydrate();
    assert.equal(useQuery.getState().queries[0].filePath, '/restart.sql');
    useQuery.getState().setSql('after restart');
    let dialogs = 0;
    globalThis.fileMocks.save = async ({ defaultPath }) => {
        dialogs++;
        assert.equal(defaultPath, '/restart.sql');
        return '/restart.sql';
    };
    const writes = [];
    globalThis.fileMocks.write = async (...args) => writes.push(args);
    await saveSqlFile('restored');
    useQuery.getState().setSql('second save');
    await saveSqlFile('restored');
    assert.equal(dialogs, 1);
    assert.deepEqual(writes, [
        ['/restart.sql', 'after restart'],
        ['/restart.sql', 'second save'],
    ]);
});

test('tab menu save writes file-backed tabs but keeps draft saves local', async () => {
    setup();
    const id = dirtyFile('/menu.sql');
    const wrote = deferred();
    globalThis.fileMocks.save = async () => '/menu.sql';
    globalThis.fileMocks.write = async (path, sql) => {
        wrote.resolve([path, sql]);
    };
    useQuery.getState().save(id);
    assert.deepEqual(await wrote.promise, ['/menu.sql', 'new']);
    await saveSqlFile(id);
    assert.equal(isDirty(useQuery.getState().queries[0]), false);
    useQuery.getState().newQuery();
    const draftId = useQuery.getState().currentQuery;
    useQuery.getState().setSql('draft');
    useQuery.getState().save(draftId);
    assert.equal(isDirty(useQuery.getState().queries.find((q) => q.id === draftId)), false);
});

test('switching away and back during a save does not resume a stale close', async () => {
    setup();
    const workspace = `workspace-${serial}`;
    const id = dirtyFile('/switch-back.sql');
    const dialog = deferred();
    globalThis.fileMocks.save = () => dialog.promise;
    useQuery.getState().requestClose([id]);
    const closing = useQuery.getState().finishClose(true);
    useQuery.getState().switchWorkspace('other');
    useQuery.getState().switchWorkspace(workspace);
    dialog.resolve('/switch-back.sql');
    await closing;
    assert.equal(isDirty(useQuery.getState().queries[0]), true);
});

test('closing a draft while its first file save is pending waits and keeps it on cancellation', async () => {
    setup();
    useQuery.getState().newQuery();
    const id = useQuery.getState().currentQuery;
    useQuery.getState().setSql('draft');
    const dialog = deferred();
    globalThis.fileMocks.save = () => dialog.promise;
    const saving = saveSqlFile(id);
    useQuery.getState().requestClose([id]);
    const closing = useQuery.getState().finishClose(true);
    dialog.resolve(null);
    await Promise.all([saving, closing]);
    assert.equal(isDirty(useQuery.getState().queries[0]), true);
});

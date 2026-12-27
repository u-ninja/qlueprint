// Run with: node --test tests/shown.test.mjs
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
globalThis.window = { localStorage: globalThis.localStorage, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
globalThis.document = { documentElement: { dataset: {}, style: { setProperty() {} } }, fonts: { load: async () => [] } };

const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { '@': path.resolve('src') } },
    plugins: [
        {
            // There is no backend: every command answers as a connection that works
            name: 'shown-test-backend',
            enforce: 'pre',
            resolveId: (id) => (id.endsWith('/bindings') ? '\0bindings' : undefined),
            load: (id) =>
                id === '\0bindings'
                    ? `export const commands = {
                        listSaved: async () => [], connectSaved: async () => {}, disconnect: async () => {},
                        listSchemas: async () => [],
                        connectionDatabases: async () => ({ current: 'shop', listed: ['shop', 'audit'], switchable: true }),
                    };`
                    : undefined,
        },
    ],
});
after(() => server.close());
const { shownConnection, shownDatabase, tabTarget } = await server.ssrLoadModule('/src/lib/shown.ts');
const { useUi } = await server.ssrLoadModule('/src/stores/ui.ts');
const { useConnections } = await server.ssrLoadModule('/src/stores/connections.ts');
const { showConnection } = await server.ssrLoadModule('/src/stores/shown.ts');
const { useQuery, activeConnection, currentQuery } = await server.ssrLoadModule('/src/stores/query.ts');

const entry = (id) => ({ id, label: id, config: { kind: 'postgres' } });
const pg = { kind: 'postgres', database: 'shop', databases: ['shop', 'audit'], switchable: true, schemas: [] };

test('falls back to the first open connection, then the first saved one', () => {
    const saved = [{ id: 'a' }, { id: 'b' }];
    assert.equal(shownConnection(saved, [{ savedId: 'a' }], { savedId: 'b', database: null }), 'b');
    // Removed, or moved to another workspace
    assert.equal(shownConnection(saved, [{ savedId: 'gone' }, { savedId: 'b' }], { savedId: 'gone', database: null }), 'b');
    assert.equal(shownConnection(saved, [], undefined), 'a');
    assert.equal(shownConnection([], [], undefined), undefined);
});

test('shows the remembered database while it exists, else the connection’s own', () => {
    const picked = { savedId: 'a', database: 'audit' };
    assert.equal(shownDatabase('a', pg, picked), 'audit');
    assert.equal(shownDatabase('a', { ...pg, databases: ['shop'] }, picked), 'shop');
    assert.equal(shownDatabase('a', { ...pg, switchable: false }, picked), 'shop');
    // A pick made for another connection doesn't carry over
    assert.equal(shownDatabase('b', pg, picked), 'shop');
    // MySQL's databases are its schemas, and a connection may name none
    const mysql = { ...pg, kind: 'mysql', database: '', databases: [], schemas: [{ name: 'crm' }, { name: 'erp' }] };
    assert.equal(shownDatabase('a', mysql, undefined), 'crm');
    assert.equal(shownDatabase('a', mysql, { savedId: 'a', database: 'erp' }), 'erp');
});

test('reads where the tab on show points', () => {
    const tabs = { activeTab: 't', queries: [], graphs: [], tables: [{ id: 't', connectionId: 'a', database: 'shop' }] };
    assert.deepEqual(tabTarget(tabs), { savedId: 'a', database: 'shop' });
    assert.equal(tabTarget({ ...tabs, activeTab: '' }), undefined);
});

test('showing another connection never retargets a query tab, and new tabs open on it', async () => {
    useConnections.setState({ saved: [entry('staging'), entry('production')] });
    await useConnections.getState().open('staging');
    useQuery.getState().newQuery();
    useQuery.getState().setSql('DELETE FROM orders');
    const staging = currentQuery(useQuery.getState());
    assert.equal(staging.connectionId, 'staging');

    showConnection('production');
    await new Promise((done) => setImmediate(done));
    useUi.getState().show('production', 'audit');
    const after = currentQuery(useQuery.getState());
    assert.deepEqual([after.id, after.connectionId, after.database], [staging.id, 'staging', 'shop']);

    useQuery.getState().newQuery();
    const made = currentQuery(useQuery.getState());
    assert.deepEqual([made.connectionId, made.database], ['production', 'audit']);
    // A file or history entry with a connection but no database runs in that connection's own
    useQuery.getState().openQuery({ sql: 'x', connectionId: 'staging' });
    assert.equal(currentQuery(useQuery.getState()).database, null);

    // Its connection closed, a tab has nothing to run on: never the open one
    await useConnections.getState().disconnect('staging');
    const { connections } = useConnections.getState();
    assert.equal(activeConnection(connections, 'staging'), undefined);
    assert.equal(activeConnection(connections, null), undefined);
});

test('the shown connection follows the tab on show and its connection picker, per workspace', () => {
    const shown = () => useUi.getState().shown[useUi.getState().workspace];
    const [first, second] = useQuery.getState().queries;
    useQuery.getState().setActiveTab(first.id);
    assert.equal(shown().savedId, 'staging');
    useQuery.getState().setConnectionId('production');
    assert.deepEqual(shown(), { savedId: 'production', database: null });
    // Typing doesn't undo a pick made at the top
    useUi.getState().show('staging', null);
    useQuery.getState().setSql('SELECT 1');
    assert.equal(shown().savedId, 'staging');
    useQuery.getState().setActiveTab(second.id);
    assert.equal(shown().savedId, 'production');

    const other = useUi.getState().createWorkspace('Client');
    useQuery.getState().switchWorkspace(other);
    assert.equal(shown(), undefined);
    useQuery.getState().switchWorkspace('local');
    assert.equal(shown().savedId, 'production');
});

test('a query on a dropped database asks for a place to run instead of moving to another', () => {
    useQuery.getState().openQuery({ sql: 'DELETE FROM orders', connectionId: 'production', database: 'audit' });
    const id = currentQuery(useQuery.getState()).id;
    useQuery.getState().retarget('production', 'audit');
    const tab = useQuery.getState().queries.find((q) => q.id === id);
    assert.deepEqual([tab.connectionId, tab.database, tab.sql], [null, null, 'DELETE FROM orders']);
    useQuery.getState().closeTab(id);
    if (useQuery.getState().closing.length) useQuery.setState((s) => ({ closing: [], queries: s.queries.filter((q) => q.id !== id) }));
});

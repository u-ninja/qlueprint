// Run with: node --test tests/stop-query.test.mjs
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

// The fake backend: a query runs until the test settles it, and a cancel settles it as Rust does
const backend = (globalThis.__backend = { runs: new Map(), cancelled: [] });

const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { '@': path.resolve('src') } },
    plugins: [
        {
            name: 'stop-test-backend',
            enforce: 'pre',
            resolveId: (id) => (id.endsWith('/bindings') ? '\0bindings' : undefined),
            load: (id) =>
                id === '\0bindings'
                    ? `const b = globalThis.__backend;
                    const output = { columns: [{ name: 'n', typeName: 'int' }], rows: [['1']], rowsAffected: 1, truncated: false, capped: false, elapsedMs: 5, earlier: [] };
                    export const commands = {
                        listSaved: async () => [], connectSaved: async () => {}, disconnect: async () => {},
                        listSchemas: async () => [],
                        connectionDatabases: async () => ({ current: 'shop', listed: ['shop'], switchable: false }),
                        runQuery: (runId) => new Promise((resolve, reject) => b.runs.set(runId, { resolve: () => resolve(output), reject })),
                        cancelQuery: async (runId) => {
                            b.cancelled.push(runId);
                            b.runs.get(runId)?.reject({ code: 'cancelled', message: 'Stopped by the user.' });
                        },
                    };`
                    : undefined,
        },
    ],
});
after(() => server.close());
const { useConnections } = await server.ssrLoadModule('/src/stores/connections.ts');
const { useQuery, currentQuery, runs } = await server.ssrLoadModule('/src/stores/query.ts');
const { createRuns, isStopped, stoppedText, elapsedText } = await server.ssrLoadModule('/src/lib/runs.ts');

const tick = () => new Promise((done) => setImmediate(done));
const tab = () => currentQuery(useQuery.getState());

useConnections.setState({ saved: [{ id: 'c', label: 'c', config: { kind: 'postgres' } }] });
await useConnections.getState().open('c');
useQuery.getState().newQuery();
useQuery.getState().setSql('SELECT 1');

test('a run has one id while it works, and none once it is over', async () => {
    const done = useQuery.getState().run();
    await tick();
    const [runId] = backend.runs.keys();
    assert.ok(runId, 'the backend was called with a run id');
    assert.equal(runs.running(tab().id), true);
    backend.runs.get(runId).resolve();
    await done;
    assert.deepEqual([runs.stopping(tab().id), tab().stopped, tab().runningSince], [false, null, null]);
    assert.equal(runs.running(tab().id), false);
    assert.equal(tab().last.ok, true);
});

test('stopping keeps the earlier result and says how long it ran, without an error', async () => {
    const before = tab().last;
    const done = useQuery.getState().run();
    await tick();
    const runId = [...backend.runs.keys()].at(-1);
    useQuery.getState().stop();
    assert.equal(runs.stopping(tab().id), true);
    await done;
    await tick();
    assert.deepEqual(backend.cancelled.at(-1), runId);
    assert.equal(tab().last, before, 'the earlier result stays');
    assert.match(tab().stopped, /^Stopped after \d+ ms$/);
    assert.deepEqual([runs.running(tab().id), runs.stopping(tab().id), tab().runningSince], [false, false, null]);
    const message = useQuery.getState().messages.at(-1);
    assert.equal(message.ok, true, 'a stop is not logged as a failure');
    // The next run clears the note
    const next = useQuery.getState().run();
    await tick();
    assert.equal(tab().stopped, null);
    backend.runs.get([...backend.runs.keys()].at(-1)).resolve();
    await next;
});

test('stopping with nothing running, or twice, does nothing more', async () => {
    const cancelled = backend.cancelled.length;
    useQuery.getState().stop();
    assert.equal(backend.cancelled.length, cancelled);
    const done = useQuery.getState().run();
    await tick();
    useQuery.getState().stop();
    useQuery.getState().stop();
    await done;
    assert.equal(backend.cancelled.length, cancelled + 1);
});

test('a stop that arrives after the run ended is harmless', async () => {
    const done = useQuery.getState().run();
    await tick();
    const { id } = tab();
    backend.runs.get([...backend.runs.keys()].at(-1)).resolve();
    await done;
    runs.stop(id);
    useQuery.getState().stop(id);
    assert.equal(tab().stopped, null);
    assert.equal(tab().last.ok, true);
    assert.equal(runs.stopping(tab().id), false);
});

test('closing a tab stops its query', async () => {
    useQuery.getState().newQuery();
    useQuery.getState().setSql('SELECT 2');
    const id = tab().id;
    const done = useQuery.getState().run();
    await tick();
    const runId = [...backend.runs.keys()].at(-1);
    useQuery.getState().closeTab(id);
    await done;
    assert.ok(backend.cancelled.includes(runId));
    assert.equal(useQuery.getState().queries.some((q) => q.id === id), false);
});

test('the run ids of a tab are tracked and stopped together', async () => {
    const stopped = [];
    const tracker = createRuns((id) => stopped.push(id));
    const a = tracker.start('t');
    const b = tracker.start('t');
    tracker.start('other');
    assert.notEqual(a, b);
    tracker.end('t', a);
    tracker.stop('t');
    await tick();
    assert.deepEqual(stopped, [b]);
    tracker.end('t', b);
    tracker.stop('t');
    await tick();
    assert.deepEqual(stopped, [b]);
    // A cancel that throws or rejects doesn't escape
    const bad = createRuns(() => Promise.reject(new Error('gone')));
    bad.start('t');
    bad.stop('t');
    await tick();
});

test('only Rust’s cancelled code counts as a stop, and the time reads plainly', () => {
    assert.equal(isStopped({ code: 'cancelled', message: 'x' }), true);
    assert.equal(isStopped({ code: 'query_failed', message: 'x' }), false);
    assert.equal(isStopped(new Error('Stopped')), false);
    assert.equal(elapsedText(3200), '3.2 s');
    assert.equal(elapsedText(850), '850 ms');
    assert.equal(stoppedText(3200, 'Stopped by the user.'), 'Stopped after 3.2 s');
    assert.match(stoppedText(3200, 'Stopped, but the server didn’t confirm it in time.'), /^Stopped after 3\.2 s, but the server/);
});

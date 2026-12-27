// Run with: node --test tests/tab-order.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
const { tabIds, moveId } = await server.ssrLoadModule('/src/lib/tab-order.ts');
const strip = (queries, tables, graphs, tabOrder) => ({
    ...Object.fromEntries(Object.entries({ queries, tables, graphs }).map(([k, v]) => [k, v.map((id) => ({ id }))])),
    tabOrder,
});

test('tabs keep their places, new ones go to the end and closed ones leave', () => {
    assert.deepEqual(tabIds(strip(['q1', 'q2'], ['t1'], ['g1'], [])), ['q1', 'q2', 't1', 'g1']);
    assert.deepEqual(tabIds(strip(['q1', 'q2'], ['t1'], [], ['t1', 'q1'])), ['t1', 'q1', 'q2']);
    assert.deepEqual(tabIds(strip(['q2'], ['t1'], [], ['t1', 'q1', 'q2'])), ['t1', 'q2']);
});

test('a tab moves either way, past any kind of tab', () => {
    assert.deepEqual(moveId(['a', 'b', 'c'], 'a', 'c'), ['b', 'c', 'a']);
    assert.deepEqual(moveId(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b']);
    const ids = ['a', 'b'];
    assert.equal(moveId(ids, 'a', 'gone'), ids);
});

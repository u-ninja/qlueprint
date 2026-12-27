// Run with: node --test tests/tree-rows.test.mjs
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
const { treeRows } = await server.ssrLoadModule('/src/lib/tree-rows.ts');

const table = (name, view = false) => ({ name, view });
const schemas = [
    { name: 'public', tables: [table('orders'), table('totals', true), table('users')], routines: [{ name: 'sum', procedure: false }] },
    { name: 'audit', tables: [table('log')], routines: [] },
];
const rows = (options) => treeRows(schemas, { prefix: 'p', database: 'shop', filter: '', headings: true, open: new Map(), ...options });
const brief = (list) => list.map((r) => `${r.level}:${r.pos}/${r.size} ${r.table?.name ?? r.routine?.name ?? r.kind ?? r.schema}`);

test('lists tables before the closed groups, with only the default schema open', () => {
    assert.deepEqual(brief(rows()), ['1:1/2 public', '2:1/4 orders', '2:2/4 users', '2:3/4 Views', '2:4/4 Functions', '1:2/2 audit']);
});

test('keeps what was opened and closed', () => {
    const [first, ...rest] = rows();
    const views = rest.find((r) => r.kind === 'Views');
    const opened = rows({ open: new Map([[views.key, true]]) });
    assert.ok(brief(opened).includes('3:1/1 totals'));
    assert.equal(rows({ open: new Map([[first.key, false]]) }).length, 2);
});

test('filtering drops schemas without a match and opens the rest', () => {
    assert.deepEqual(brief(rows({ filter: 'tot' })), ['1:1/1 public', '2:1/1 Views', '3:1/1 totals']);
});

test('MySQL lists its rows without a heading', () => {
    assert.equal(brief(rows({ headings: false }))[0], '1:1/4 orders');
});

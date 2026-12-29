// Run with: node --test tests/edit-statements.test.mjs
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
            name: 'edit-test-backend',
            enforce: 'pre',
            resolveId: (id) => (id.endsWith('/bindings') ? '\0bindings' : undefined),
            load: (id) => (id === '\0bindings' ? 'export const commands = {};' : undefined),
        },
    ],
});
after(() => server.close());
const { editPlan, editStatements } = await server.ssrLoadModule('/src/stores/query.ts');

const columns = [
    { name: 'id', kind: 'number' },
    { name: 'name', kind: 'text' },
];
const update = { pk: [['id', '1']], changes: { name: { from: 'a', to: "O'Neil" } } };
const remove = { pk: [['id', '2']], changes: {}, op: 'delete' };
const insert = { pk: [['', 'x']], changes: { id: { from: null, to: '3' }, name: { from: null, to: null } }, op: 'insert' };

test('deletes run first, then updates, then inserts, whatever order the rows were staged in', () => {
    const sql = editStatements('postgres', 'public', 'users', columns, [insert, update, remove]);
    assert.deepEqual(
        sql.map((s) => s.split(' ')[0]),
        ['DELETE', 'UPDATE', 'INSERT'],
    );
});

test('each statement names the row it writes, and finds it by its loaded primary key', () => {
    const plan = editPlan('postgres', 'public', 'users', columns, [insert, update, remove]);
    assert.deepEqual(
        plan.map((p) => p.row),
        [remove, update, insert],
    );
    assert.equal(plan[0].sql, 'DELETE FROM "public"."users" WHERE "id" = 2');
    assert.equal(plan[1].sql, `UPDATE "public"."users" SET "name" = 'O''Neil' WHERE "id" = 1`);
});

test('what Save sends is the plan’s SQL, and one row alone gives only its own statement', () => {
    const rows = [update, remove, insert];
    assert.deepEqual(
        editStatements('mysql', 'shop', 'users', columns, rows),
        editPlan('mysql', 'shop', 'users', columns, rows).map((p) => p.sql),
    );
    assert.deepEqual(
        editPlan('mysql', 'shop', 'users', columns, [update]).map((p) => p.row),
        [update],
    );
    assert.equal(editPlan('mysql', 'shop', 'users', columns, []).length, 0);
});

test('an inserted row writes NULL and numbers as such; an empty one takes the defaults', () => {
    const [{ sql }] = editPlan('postgres', 'public', 'users', columns, [insert]);
    assert.match(sql, /^INSERT INTO "public"\."users"/);
    assert.ok(sql.includes('NULL') && !sql.endsWith(';'));
    const empty = { pk: [['', 'y']], changes: {}, op: 'insert' };
    assert.match(editStatements('postgres', 'public', 'users', columns, [empty])[0], /DEFAULT VALUES$/);
    assert.match(editStatements('mysql', 'shop', 'users', columns, [empty])[0], /\(\) VALUES \(\)$/);
});

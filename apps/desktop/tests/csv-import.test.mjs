// Run with: node --test tests/csv-import.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';

const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { '@': path.resolve('src') } },
});
after(() => server.close());
const m = await server.ssrLoadModule('/src/lib/csv-import.ts');

const col = (name, extra = {}) => ({ name, typeName: 'text', nullable: true, hasDefault: false, generated: null, ...extra });
const columns = [
    col('id', { nullable: false, generated: 'identity' }),
    col('email', { nullable: false }),
    col('name'),
    col('created', { nullable: false, hasDefault: true }),
];

test('generated columns are not offered', () => {
    assert.deepEqual(
        m.importable(columns).map((c) => c.name),
        ['email', 'name', 'created'],
    );
});

test('only a NOT NULL column with no default that nothing goes to is missing', () => {
    assert.deepEqual(m.missingRequired(columns, ['name', null]), ['email']);
    assert.deepEqual(m.missingRequired(columns, ['email']), []);
    // The generated id and the defaulted column never block
    assert.deepEqual(m.missingRequired(columns, ['email', 'name']), []);
});

test('two file columns going to one table column is caught', () => {
    assert.deepEqual(m.doubled(['a', null, 'a', 'b']), ['a']);
    assert.deepEqual(m.doubled(['a', 'b', null, null]), []);
});

test('a mapping is changed one column at a time, and stale names are dropped', () => {
    assert.deepEqual(m.withMapping(['a', 'b'], 1, null), ['a', null]);
    assert.deepEqual(m.validMapping(columns, ['email', 'id', 'gone', null]), ['email', null, null, null]);
});

test('Import says what is in the way, most basic first', () => {
    assert.match(m.importBlocker(columns, [null, null], 0), /at least one/);
    assert.match(m.importBlocker(columns, ['email', 'email'], 0), /“email”/);
    assert.match(m.importBlocker(columns, ['name'], 0), /“email” can’t be empty/);
    assert.match(m.importBlocker(columns, ['email'], 3), /3 rows have a problem/);
    assert.equal(m.importBlocker(columns, ['email', 'name'], 0), undefined);
});

test('the NULL choice carries text only when it is “other text”', () => {
    assert.deepEqual(m.nullRule('word', 'x'), { kind: 'word', text: '' });
    assert.deepEqual(m.nullRule('custom', 'N/A'), { kind: 'custom', text: 'N/A' });
    assert.ok(m.nullRuleError({ kind: 'custom', text: '' }));
    assert.equal(m.nullRuleError({ kind: 'empty', text: '' }), undefined);
});

test('rows are estimated from the size of the first ones', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ line: i + 2, cells: ['abc', 'de'] }));
    // (3 + 1) + (2 + 1) + 1 = 8 bytes a row
    assert.equal(m.estimateRows(8_000_000, rows), 1_000_000);
    assert.equal(m.estimateRows(100, []), null);
});

test('the same mapping keeps its array, so nothing downstream runs again', () => {
    const prev = ['a', null];
    assert.equal(m.keepIfSame(prev, ['a', null]), prev);
    assert.deepEqual(m.keepIfSame(prev, ['a', 'b']), ['a', 'b']);
    assert.equal(m.isRequired(col('x', { nullable: false })), true);
    assert.equal(m.isRequired(col('x', { nullable: false, hasDefault: true })), false);
});

test('the first look at a file takes the guess, and the same file again keeps what was matched', () => {
    const guess = ['email', 'name'];
    // First open: nothing matched yet, the file is new
    assert.deepEqual(m.nextMapping(columns, [], guess, false), guess);
    // The same columns again (an option changed): the person's matching stays, even a skip
    assert.deepEqual(m.nextMapping(columns, ['name', null], guess, true), ['name', null]);
    // Another file: the guess again
    assert.deepEqual(m.nextMapping(columns, ['name', null], guess, false), guess);
});

test('the preview keeps the file’s order and leaves skipped columns out', () => {
    assert.deepEqual(m.previewColumns(['A', 'B', 'C'], ['x', null, 'z']), [
        { from: 0, to: 'x', name: 'A' },
        { from: 2, to: 'z', name: 'C' },
    ]);
});

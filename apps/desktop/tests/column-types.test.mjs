// Run with: node --test tests/column-types.test.mjs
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
const { columnTypes, isListed, matchTypes } = await server.ssrLoadModule('/src/lib/column-types.ts');
const names = (kind, typed) => matchTypes(columnTypes[kind], typed).map((t) => t.name);

test('types are found by name, then by the words people use for them', () => {
    assert.equal(names('postgres', 'int')[0], 'integer');
    assert.equal(names('postgres', 'time')[0], 'timestamptz');
    assert.deepEqual(names('postgres', 'string'), ['text', 'varchar(255)', 'char(2)']);
    assert.deepEqual(names('mssql', 'bool'), ['bit']);
    assert.ok(names('mysql', 'uuid').includes('char(36)'));
    assert.equal(names('sqlite', '').length, 5);
});

test('a length or type of the person’s own is left alone', () => {
    assert.deepEqual(names('postgres', 'varchar(80)'), []);
    assert.deepEqual(names('postgres', 'mood'), []);
});

test('a type is recognised under its longer name; the database’s own are not', () => {
    assert.ok(isListed(columnTypes.postgres, 'timestamp with time zone'));
    assert.ok(isListed(columnTypes.postgres, 'character varying(80)'));
    assert.ok(!isListed(columnTypes.postgres, 'mood'));
});

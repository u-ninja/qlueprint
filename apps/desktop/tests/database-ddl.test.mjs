// Run with: node --test tests/database-ddl.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true } });
after(() => server.close());
const { databaseSql, sameDatabase, supports } = await server.ssrLoadModule('/src/lib/database-ddl.ts');
const { changeSql, destroysData } = await server.ssrLoadModule('/src/lib/schema-ddl.ts');

const create = (kind, options) => databaseSql(kind, { op: 'createDatabase', ...options });

test('creates a database with each engine’s options', () => {
    assert.equal(
        create('postgres', { name: 'Shop "A"', owner: 'bob', encoding: 'UTF8' }),
        `CREATE DATABASE "Shop ""A""" OWNER "bob" ENCODING 'UTF8' TEMPLATE template0`,
    );
    assert.equal(
        create('mysql', { name: 'shop', charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci' }),
        'CREATE DATABASE `shop` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
    );
    assert.equal(create('mssql', { name: 'a]b', collation: 'Latin1_General_CI_AS' }), 'CREATE DATABASE [a]]b] COLLATE Latin1_General_CI_AS');
    assert.equal(create('postgres', { name: 'a', owner: '', encoding: '' }), 'CREATE DATABASE "a"');
});

test('renames and drops databases and schemas', () => {
    assert.equal(databaseSql('postgres', { op: 'renameDatabase', name: 'a', to: 'b' }), 'ALTER DATABASE "a" RENAME TO "b"');
    assert.equal(databaseSql('mssql', { op: 'renameDatabase', name: 'a', to: 'b' }), 'ALTER DATABASE [a] MODIFY NAME = [b]');
    assert.equal(databaseSql('postgres', { op: 'dropDatabase', name: 'a' }), 'DROP DATABASE "a"');
    assert.equal(databaseSql('postgres', { op: 'createSchema', name: 's' }), 'CREATE SCHEMA "s"');
    assert.equal(databaseSql('postgres', { op: 'renameSchema', name: 's', to: 't' }), 'ALTER SCHEMA "s" RENAME TO "t"');
    assert.equal(databaseSql('postgres', { op: 'dropSchema', name: 's', cascade: false }), 'DROP SCHEMA "s"');
    assert.equal(databaseSql('postgres', { op: 'dropSchema', name: 's', cascade: true }), 'DROP SCHEMA "s" CASCADE');
});

test('knows what each engine can do', () => {
    const ops = ['createDatabase', 'renameDatabase', 'dropDatabase', 'createSchema', 'renameSchema', 'dropSchema'];
    const supported = (kind) => ops.filter((op) => supports(kind, op));
    assert.deepEqual(supported('postgres'), ops);
    assert.deepEqual(supported('mysql'), ['createDatabase', 'dropDatabase']);
    assert.deepEqual(supported('mssql'), ['createDatabase', 'renameDatabase', 'dropDatabase', 'createSchema', 'dropSchema']);
    assert.deepEqual(supported('sqlite'), []);
});

test('tells databases apart the way the engine does', () => {
    assert.equal(sameDatabase('postgres', 'Shop', 'shop'), false);
    assert.equal(sameDatabase('mysql', 'Shop', 'shop'), true);
    assert.equal(sameDatabase('mssql', 'Shop', 'shop'), true);
});

test('refuses what it can’t write safely', () => {
    assert.throws(() => create('mysql', { name: 'a', charset: 'utf8; DROP' }));
    assert.throws(() => create('mssql', { name: 'a', collation: 'x y' }));
    assert.throws(() => databaseSql('mssql', { op: 'dropSchema', name: 's', cascade: true }));
    assert.throws(() => databaseSql('mysql', { op: 'renameDatabase', name: 'a', to: 'b' }));
});

test('empties a table', () => {
    const change = { op: 'emptyTable', table: 't' };
    assert.equal(changeSql('postgres', 's', change), 'TRUNCATE TABLE "s"."t"');
    assert.equal(changeSql('sqlite', 'main', change), 'DELETE FROM "main"."t"');
    assert.equal(destroysData(change), true);
});

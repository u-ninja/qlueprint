// Run with: node --test tests/json-rows.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import { inferred, inferTypes, parseJson, serialize } from '../src/lib/json-doc.ts';

const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { '@': path.resolve('src') } },
});
after(() => server.close());
const { flatten, byId, openDepthFor } = await server.ssrLoadModule('/src/components/workspace/JsonEditor.tsx');

const document = (n) =>
    JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: i, name: `item ${i}`, tags: ['a', 'b'], nested: { x: i, y: 'z'.repeat(30) } })));

test('a 1 MB document is parsed and its rows built in well under a second, and stays that way as it grows', () => {
    const times = [];
    for (const n of [2500, 10000]) {
        const text = document(n);
        const start = performance.now();
        const parsed = parseJson(text);
        assert.ok(parsed.ok);
        const originals = byId(parsed.root);
        const depth = openDepthFor(text.length);
        const rows = flatten(parsed.root, (_, d) => d < depth, null, originals);
        times.push([text.length, performance.now() - start, rows.length]);
    }
    const [small, big] = times;
    assert.ok(big[0] > 1_000_000, 'the big one is over 1 MB');
    assert.ok(big[1] < 1000, `1 MB took ${big[1].toFixed(0)} ms`);
    // Four times the text takes about four times as long, not sixteen
    assert.ok(big[1] < Math.max(small[1] * 12, 50), `${small[1].toFixed(1)} ms then ${big[1].toFixed(1)} ms`);
    // Closed, a big document is one row an item
    assert.equal(big[2], 10000);
});

test('a small document still opens two levels, a big one none', () => {
    assert.equal(openDepthFor(2000), 2);
    assert.equal(openDepthFor(2_000_000), 0);
});

test('what is typed into a new field is read as a number, true, false or null', () => {
    assert.deepEqual(inferred('7'), { type: 'number', raw: '7' });
    assert.deepEqual(inferred(' -1.5e3 '), { type: 'number', raw: '-1.5e3' });
    assert.deepEqual(inferred('true'), { type: 'boolean', value: true });
    assert.deepEqual(inferred('false'), { type: 'boolean', value: false });
    assert.deepEqual(inferred('null'), { type: 'null' });
    // Text stays text, and so does anything a number can't be: leading zeros, words, the empty string
    for (const text of ['seven', '', '007', '1,5', 'True', '0x10']) assert.equal(inferred(text).type, 'string', text);
    assert.equal(inferred('say "hi"').raw, '"say \\"hi\\""');
});

test('only the fields named are read that way, wherever they are', () => {
    const root = parseJson('{"a":"7","b":"7","c":{"d":"true"}}').root;
    const [a, , c] = root.entries;
    const ids = new Set([a.id, c.value.entries[0].id]);
    assert.equal(serialize(inferTypes(root, ids)), '{"a":7,"b":"7","c":{"d":true}}');
    // Nothing named, nothing changed
    assert.equal(inferTypes(root, new Set()), root);
});

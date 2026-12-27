// Run with: node --test tests/json-doc.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clone, diff, parseJson, problems, rebase, same, serialize, styleOf, COMPACT, PRETTY } from '../src/lib/json-doc.ts';

const parse = (text) => {
    const p = parseJson(text);
    assert.ok(p.ok, `${text.slice(0, 60)}: ${p.message}`);
    return p.root;
};
const roundTrip = (text) => assert.equal(serialize(parse(text), styleOf(text)), text);

test('round trips keep number text, key order, duplicate keys and escapes', () => {
    roundTrip('{"big":9007199254740993,"price":1.10,"huge":1e400,"neg":-0,"e":1E+2}');
    roundTrip('{"b":1,"a":2,"a":3,"10":4,"2":5,"__proto__":6}');
    roundTrip('["\\u0041\\/\\n\\t\\"\\\\","é 🎉 \\ud800","",null,true,false,{},[]]');
    roundTrip('{"a": 1, "b": [1, 2], "c": {"d": null}}');
    roundTrip('{\n    "a": [\n        1,\n        2\n    ],\n    "b": {}\n}');
    for (const scalar of ['5', '"x"', 'null', 'true', '1.50']) roundTrip(scalar);
});

test('compact and pretty layouts', () => {
    const root = parse(' { "a" : [ 1 , { "b" : 2 } ] } ');
    assert.equal(serialize(root, COMPACT), '{"a":[1,{"b":2}]}');
    assert.equal(serialize(root, PRETTY), '{\n  "a": [\n    1,\n    {\n      "b": 2\n    }\n  ]\n}');
    assert.equal(serialize(root, COMPACT, 5), '{"a":…');
});

test('errors say where', () => {
    const at = (text) => {
        const p = parseJson(text);
        assert.equal(p.ok, false, text);
        return [p.line, p.column, p.message];
    };
    assert.deepEqual(at('{\n  "a": 1\n  "b": 2\n}'), [3, 3, 'expected a comma or “}”']);
    assert.deepEqual(at('[1,]').slice(0, 2), [1, 3]);
    assert.match(at('{a:1}')[2], /key in quotes/);
    assert.match(at('{"a" 1}')[2], /colon/);
    assert.match(at('"abc')[2], /closed/);
    assert.match(at('1 2')[2], /after the end/);
    for (const bad of ['', '01', '1.', '+1', 'NaN', "'a'", '{"a":}', '[', '"\t"', '"\\x"']) at(bad);
});

test('deep nesting and large documents don’t overflow', () => {
    const deep = '['.repeat(100_000) + ']'.repeat(100_000);
    const root = parse(deep);
    assert.equal(serialize(root), deep);
    assert.ok(same(root, parse(deep)));
    assert.ok(serialize(root, PRETTY).length < 20_000_000);
    assert.equal(diff(root, clone(root)).changes.length, 0);
    assert.deepEqual(problems(root), { badNumber: false, duplicates: 0 });
    const long = `"${'a\\n'.repeat(500_000)}"`;
    roundTrip(long);
});

test('same ignores escaping but not order or number text', () => {
    assert.ok(same(parse('{"\\u0061":"\\u0062"}'), parse('{"a":"b"}')));
    assert.ok(!same(parse('{"a":1,"b":2}'), parse('{"b":2,"a":1}')));
    assert.ok(!same(parse('1.10'), parse('1.1')));
});

test('diff names each change by its path', () => {
    const a = parse('{"address":{"city":"Oslo","zip":1},"tags":["a","b"],"old":true,"my key":1}');
    const b = parse('{"address":{"city":"Bergen","zip":1},"tags":["a","b","new"],"my key":2}');
    assert.deepEqual(diff(a, b).changes, [
        { path: 'address.city', from: '"Oslo"', to: '"Bergen"' },
        { path: 'tags[2]', to: '"new"' },
        { path: 'old', from: 'true' },
        { path: '["my key"]', from: '1', to: '2' },
    ]);
});

test('removing or inserting a list item is one change', () => {
    const a = parse('[{"n":1},{"n":2},{"n":3}]');
    assert.deepEqual(diff(a, parse('[{"n":1},{"n":3}]')).changes, [{ path: '[1]', from: '{"n": 2}' }]);
    assert.deepEqual(diff(a, parse('[0,{"n":1},{"n":2},{"n":3}]')).changes, [{ path: '[0]', to: '0' }]);
    assert.equal(diff(a, parse('[1,2,3]'), 2).more, true);
});

test('rebase keeps the ids of what stayed and marks what went', () => {
    const original = parse('{"a":1,"b":{"c":2},"d":3}');
    const next = rebase(original, parse('{"a":1,"b":{"c":5}}'));
    assert.deepEqual(
        next.entries.map((e) => [e.id, !!e.removed]),
        original.entries.map((e, i) => [e.id, i === 2]),
    );
    assert.equal(next.entries[0], original.entries[0]);
    assert.equal(serialize(next), '{"a":1,"b":{"c":5}}');
    assert.equal(rebase(original, parse('{ "a": 1, "b": { "c": 2 }, "d": 3 }')), original);
});

test('duplicate keys and invalid numbers are counted', () => {
    assert.equal(problems(parse('{"a":1,"\\u0061":2,"b":{"a":1}}')).duplicates, 1);
    assert.equal(problems({ type: 'number', raw: '1.' }).badNumber, true);
});

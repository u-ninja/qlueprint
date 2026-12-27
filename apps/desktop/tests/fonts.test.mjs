// Run with: node --test tests/fonts.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true } });
after(() => server.close());
const { choiceOf, choiceValue, fontChoices, fontOptions, fontStack, isInstalled, quoteFamily, usedFonts } =
    await server.ssrLoadModule('/src/lib/fonts.ts');

test('quotes a font name so it stays one CSS string', () => {
    assert.equal(quoteFamily('  Comic Sans MS '), '"Comic Sans MS"');
    assert.equal(quoteFamily('a"; color: red\\'), '"a\\"; color: red\\\\"');
    assert.equal(quoteFamily('a\nb'), '"ab"');
});

test('starts from the defaults and drops fonts that are no longer offered', () => {
    const fresh = fontChoices();
    assert.deepEqual([fresh.interface.id, fresh.data.id, fresh.sql.id], ['barlow', 'same', 'jetbrains']);
    const stale = fontChoices({ interface: { id: 'gone', name: 1 }, sql: { id: 'geist', name: '' }, data: { id: 'fira-code', name: '' } });
    assert.deepEqual(stale.interface, { id: 'barlow', name: '' });
    assert.equal(stale.sql.id, 'jetbrains');
    assert.equal(stale.data.id, 'fira-code');
});

test('builds each slot’s font-family, with the default behind this computer’s', () => {
    const choices = fontChoices({ interface: { id: 'inter', name: '' }, data: { id: 'custom', name: 'Iosevka' } });
    assert.equal(fontStack(choices, 'interface'), '"Inter Variable", ui-sans-serif, system-ui, sans-serif');
    assert.equal(fontStack(choices, 'data'), '"Iosevka", var(--font-ui)');
    assert.equal(fontStack(fontChoices(), 'data'), 'var(--font-ui)');
    const empty = fontChoices({ sql: { id: 'custom', name: '  ' } });
    assert.equal(fontStack(empty, 'sql'), '"JetBrains Mono Variable", ui-monospace, monospace');
});

test('loads only the fonts in use, and the fallback behind this computer’s', () => {
    const ids = (saved) => usedFonts(fontChoices(saved)).map((f) => f.id);
    assert.deepEqual(ids(), ['barlow', 'jetbrains']);
    assert.deepEqual(ids({ interface: { id: 'custom', name: 'X' }, data: { id: 'plex-mono', name: '' } }), ['barlow', 'plex-mono', 'jetbrains']);
});

test('calls a font installed when it measures unlike a fallback', () => {
    const width = (font) => (font.includes('"Here"') ? 10 : font.endsWith('serif') ? 20 : 30);
    assert.equal(isInstalled('Here', width), true);
    assert.equal(isInstalled('Missing', width), false);
});

const installed = [
    { family: 'Arial', monospace: false },
    { family: 'Consolas', monospace: true },
    { family: 'inter', monospace: false },
    { family: 'JetBrains Mono', monospace: true },
    { family: 'Wingdings', monospace: false },
];
const local = (slot) => fontOptions(slot, installed).filter((o) => o.group === 'On this computer');

test('groups the included fonts first and leaves out installed copies of them', () => {
    const options = fontOptions('data', installed);
    assert.equal(options[0].value, 'same');
    const groups = options.map((o) => o.group);
    assert.equal(groups.lastIndexOf('Included with QluePrint') < groups.indexOf('On this computer'), true);
    assert.deepEqual(
        local('data').map((o) => o.label),
        ['Arial', 'Consolas', 'Wingdings'],
    );
});

test('puts fixed-width fonts first for SQL only', () => {
    assert.deepEqual(
        local('sql').map((o) => o.label),
        ['Consolas', 'Arial', 'Wingdings'],
    );
    assert.deepEqual(
        local('interface').map((o) => o.label),
        ['Arial', 'Consolas', 'Wingdings'],
    );
});

test('draws each font in itself, and picture fonts in the interface font', () => {
    const [arial, , wingdings] = local('interface');
    assert.equal(arial.fontFamily, '"Arial", var(--font-ui)');
    assert.equal(wingdings.fontFamily, undefined);
});

test('turns a menu value into a saved choice and back', () => {
    for (const value of ['inter', 'custom:Fira: Sans']) assert.equal(choiceValue(choiceOf(value)), value);
    assert.deepEqual(fontChoices({ sql: choiceOf('custom:Consolas') }).sql, { id: 'custom', name: 'Consolas' });
});

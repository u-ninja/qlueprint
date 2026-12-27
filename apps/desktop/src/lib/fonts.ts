import type { InstalledFont } from '../bindings';

/** The fonts Settings offers, and the pure parts of choosing one. Add or remove a font here only */

export type Font = {
    id: string;
    label: string;
    /** The family name its CSS declares */
    family: string;
    role: 'interface' | 'sql';
    /** Brings in its @font-face rules, bundled so they work offline (all OFL-1.1). Run only once it's chosen */
    load: () => Promise<unknown>;
};

/** The first font of each role is that role's default */
export const fonts: Font[] = [
    {
        id: 'barlow',
        label: 'Barlow Semi Condensed',
        family: 'Barlow Semi Condensed',
        role: 'interface',
        load: () =>
            Promise.all([
                import('@fontsource/barlow-semi-condensed/400.css'),
                import('@fontsource/barlow-semi-condensed/500.css'),
                import('@fontsource/barlow-semi-condensed/600.css'),
            ]),
    },
    { id: 'geist', label: 'Geist', family: 'Geist Variable', role: 'interface', load: () => import('@fontsource-variable/geist/index.css') },
    { id: 'inter', label: 'Inter', family: 'Inter Variable', role: 'interface', load: () => import('@fontsource-variable/inter/index.css') },
    {
        id: 'plex-sans',
        label: 'IBM Plex Sans',
        family: 'IBM Plex Sans Variable',
        role: 'interface',
        load: () => import('@fontsource-variable/ibm-plex-sans/index.css'),
    },
    {
        id: 'atkinson',
        label: 'Atkinson Hyperlegible Next',
        family: 'Atkinson Hyperlegible Next Variable',
        role: 'interface',
        load: () => import('@fontsource-variable/atkinson-hyperlegible-next/index.css'),
    },
    {
        id: 'jetbrains',
        label: 'JetBrains Mono',
        family: 'JetBrains Mono Variable',
        role: 'sql',
        load: () => import('@fontsource-variable/jetbrains-mono/index.css'),
    },
    {
        id: 'fira-code',
        label: 'Fira Code',
        family: 'Fira Code Variable',
        role: 'sql',
        load: () => import('@fontsource-variable/fira-code/index.css'),
    },
    {
        id: 'plex-mono',
        label: 'IBM Plex Mono',
        family: 'IBM Plex Mono',
        role: 'sql',
        load: () =>
            Promise.all([
                import('@fontsource/ibm-plex-mono/400.css'),
                import('@fontsource/ibm-plex-mono/500.css'),
                import('@fontsource/ibm-plex-mono/600.css'),
            ]),
    },
];

export type FontSlot = 'interface' | 'data' | 'sql';
/** `id` is a font's, SAME (table data only) or CUSTOM; `name` is the font on this computer chosen for CUSTOM */
export type FontChoice = { id: string; name: string };
export type FontChoices = Record<FontSlot, FontChoice>;
export const SAME = 'same';
export const CUSTOM = 'custom';

export const defaultFont = (role: Font['role']) => fonts.find((f) => f.role === role)!;
const defaultId = (slot: FontSlot) => (slot === 'data' ? SAME : defaultFont(slot).id);
const offered = (slot: FontSlot) => (slot === 'data' ? fonts : fonts.filter((f) => f.role === slot));

const INCLUDED = 'Included with QluePrint';
const COMPUTER = 'On this computer';
/** Menu values of fonts on this computer, apart from the included fonts' ids */
const PREFIX = `${CUSTOM}:`;
/** Fonts of pictures, whose own names would be unreadable drawn in them */
const PICTURES = /dings|symbol|mdl2|icons|marlett|emoji|ms outlook|reference specialty/i;

const bundledNames = new Set(fonts.flatMap((f) => [f.label, f.family]).map((n) => n.toLowerCase()));

/** A slot's menu: the included fonts, then this computer's, without the ones already included */
export function fontOptions(slot: FontSlot, installed: InstalledFont[] = []) {
    const seen = new Set(bundledNames);
    const local = installed.filter(({ family }) => !seen.has(family.toLowerCase()) && seen.add(family.toLowerCase()));
    // SQL wants columns to line up: fixed-width first, each half still in the order it came
    if (slot === 'sql') local.sort((a, b) => Number(b.monospace) - Number(a.monospace));
    return [
        ...(slot === 'data' ? [{ value: SAME, label: 'Same as interface', group: INCLUDED, fontFamily: undefined }] : []),
        ...offered(slot).map((f) => ({ value: f.id, label: f.label, group: INCLUDED, fontFamily: quoteFamily(f.family) })),
        ...local.map(({ family }) => ({
            value: PREFIX + family,
            label: family,
            group: COMPUTER,
            fontFamily: PICTURES.test(family) ? undefined : `${quoteFamily(family)}, var(--font-ui)`,
        })),
    ];
}

export const choiceValue = ({ id, name }: FontChoice) => (id === CUSTOM ? PREFIX + name : id);

export const choiceOf = (value: string): FontChoice =>
    value.startsWith(PREFIX) ? { id: CUSTOM, name: value.slice(PREFIX.length) } : { id: value, name: '' };

/** Saved choices with anything missing or no longer offered (a font taken off the list) back at its default */
export function fontChoices(saved?: Partial<FontChoices>): FontChoices {
    const choice = (slot: FontSlot): FontChoice => {
        const { id, name } = saved?.[slot] ?? {};
        const known = id === CUSTOM || fontOptions(slot).some((o) => o.value === id);
        return { id: known ? id! : defaultId(slot), name: typeof name === 'string' ? name : '' };
    };
    return { interface: choice('interface'), data: choice('data'), sql: choice('sql') };
}

/** A font's name, from the system or a saved setting, as one quoted CSS string that can't end early */
export function quoteFamily(name: string) {
    const printable = name.replace(/\p{Cc}/gu, '').trim();
    return `"${printable.replace(/["\\]/g, '\\$&')}"`;
}

const fallbacks = { interface: 'ui-sans-serif, system-ui, sans-serif', sql: 'ui-monospace, monospace' };

/** The CSS font-family for a slot. A font that isn't on this computer falls through to the slot's default */
export function fontStack(choices: FontChoices, slot: FontSlot): string {
    const { id, name } = choices[slot];
    const picked = offered(slot).find((f) => f.id === id);
    if (picked) return `${quoteFamily(picked.family)}, ${fallbacks[picked.role]}`;
    const usual = slot === 'data' ? 'var(--font-ui)' : `${quoteFamily(defaultFont(slot).family)}, ${fallbacks[slot]}`;
    return id === CUSTOM && name.trim() ? `${quoteFamily(name)}, ${usual}` : usual;
}

/** The bundled fonts the choices draw with, fallbacks included */
export function usedFonts(choices: FontChoices): Font[] {
    const used = (['interface', 'data', 'sql'] as const).flatMap((slot) => {
        const picked = offered(slot).find((f) => f.id === choices[slot].id);
        if (picked) return [picked];
        // Table data falls back to the interface font, which is already in the list
        return slot === 'data' ? [] : [defaultFont(slot)];
    });
    return [...new Set(used)];
}

let ruler: CanvasRenderingContext2D | null = null;

/** How wide text is in a CSS font shorthand, measured on a canvas */
export function textWidth(font: string, text: string) {
    ruler ??= document.createElement('canvas').getContext('2d')!;
    ruler.font = font;
    return ruler.measureText(text).width;
}

/**
 * Whether a font of this name can be drawn. document.fonts.check() says yes to missing fonts in Chromium, so
 * measure instead: a missing one comes out exactly as wide as whichever fallback follows it, both times
 */
export function isInstalled(name: string, width: typeof textWidth = textWidth) {
    const sample = 'mmmmmmmmmmlli1WQ0@';
    return ['monospace', 'serif'].some((base) => width(`72px ${quoteFamily(name)}, ${base}`, sample) !== width(`72px ${base}`, sample));
}

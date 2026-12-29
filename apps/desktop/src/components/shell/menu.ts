import { useEffect } from 'react';
import { formatEditor } from '@/lib/format-editor';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useQuery } from '@/stores/query';
import { useUi, type Theme, type View } from '@/stores/ui';
import type { Motion } from '@/lib/spring';
import { isMac, isTauri } from '@/lib/utils';
import { checkForUpdates } from '@/stores/updates';
import { openSqlFile, saveSqlFile } from '@/stores/sql-files';

// The app menu, shared by the in-app menu bar (Windows, Linux) and the native macOS menu, which
// is built in src-tauri/src/chrome.rs with the same item ids. Both run the actions below.

export type MenuItem = {
    id: string;
    label: string;
    /** Shown in the in-app menu, which only Windows and Linux use, and bound app-wide */
    keys?: string;
    /** The browser or editor already handles the shortcut while typing; only clicks run it */
    typing?: true;
    /** Ticked when true */
    checked?: (state: MenuState) => boolean;
};
/** One-of-many choice, e.g. Theme */
export type Submenu = { label: string; items: MenuItem[]; selected: (state: MenuState) => string };
export type MenuEntry = MenuItem | Submenu | 'separator';
export type Menu = { label: string; entries: MenuEntry[] };

/** The store fields the ticks show */
export type MenuState = Pick<ReturnType<typeof useUi.getState>, 'sidebarOpen' | 'inspectorOpen' | 'theme' | 'motion'>;

/** Item id → what it does. Items with no action are features that aren't built yet. */
export type Actions = Partial<Record<string, () => void>>;

/** The sidebar's views and their names */
export const views: { value: View; label: string }[] = [
    { value: 'workspace', label: 'Workspace' },
    { value: 'history', label: 'History' },
    { value: 'servers', label: 'Local servers' },
    { value: 'audit', label: 'Audit log' },
    { value: 'settings', label: 'Settings' },
];

export const themes: { value: Theme; label: string }[] = [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'system', label: 'Match system' },
];

export const motions: { value: Motion; label: string }[] = [
    { value: 'spring', label: 'Spring physics' },
    { value: 'subtle', label: 'Subtle' },
    { value: 'off', label: 'Reduced' },
];

export const menus: Menu[] = [
    {
        label: 'File',
        entries: [
            { id: 'new-query', label: 'New query', keys: 'Ctrl+T' },
            { id: 'new-connection', label: 'New connection…' },
            { id: 'open-file', label: 'Open SQL file…', keys: 'Ctrl+O' },
            'separator',
            { id: 'save', label: 'Save', keys: 'Ctrl+S' },
            { id: 'close-tab', label: 'Close tab', keys: 'Ctrl+W' },
            'separator',
            { id: 'settings', label: 'Settings…', keys: 'Ctrl+,' },
            'separator',
            { id: 'exit', label: 'Exit' },
        ],
    },
    {
        label: 'Edit',
        entries: [
            { id: 'undo', label: 'Undo', keys: 'Ctrl+Z', typing: true },
            { id: 'redo', label: 'Redo', keys: 'Ctrl+Y', typing: true },
            'separator',
            { id: 'cut', label: 'Cut', keys: 'Ctrl+X', typing: true },
            { id: 'copy', label: 'Copy', keys: 'Ctrl+C', typing: true },
            { id: 'paste', label: 'Paste', keys: 'Ctrl+V', typing: true },
            'separator',
            { id: 'select-all', label: 'Select all', keys: 'Ctrl+A', typing: true },
        ],
    },
    {
        label: 'View',
        entries: [
            { id: 'command-palette', label: 'Command palette…', keys: 'Ctrl+Shift+P' },
            'separator',
            // Settings has its own item (File, or the app menu on macOS)
            ...views.filter(({ value }) => value !== 'settings').map(({ value, label }) => ({ id: `view-${value}`, label })),
            'separator',
            { id: 'toggle-sidebar', label: 'Sidebar', keys: 'Ctrl+B', checked: (s) => s.sidebarOpen },
            { id: 'toggle-inspector', label: 'Inspector', checked: (s) => s.inspectorOpen },
            'separator',
            {
                label: 'Theme',
                items: themes.map(({ value, label }) => ({ id: `theme-${value}`, label })),
                selected: (s) => `theme-${s.theme}`,
            },
            {
                label: 'Motion',
                items: motions.map(({ value, label }) => ({ id: `motion-${value}`, label })),
                selected: (s) => `motion-${s.motion}`,
            },
        ],
    },
    {
        label: 'Query',
        entries: [
            { id: 'run', label: 'Run', keys: 'Ctrl+Enter' },
            { id: 'stop', label: 'Stop', keys: 'Ctrl+.' },
            'separator',
            { id: 'explain', label: 'Explain', keys: 'Ctrl+E' },
            { id: 'explain-analyze', label: 'Explain analyze', keys: 'Ctrl+Shift+E' },
            { id: 'format', label: 'Format', keys: 'Shift+Alt+F' },
        ],
    },
    {
        label: 'Help',
        entries: [
            { id: 'shortcuts', label: 'Keyboard shortcuts' },
            { id: 'check-updates', label: 'Check for updates…' },
            { id: 'about', label: 'About QluePrint' },
        ],
    },
];

/** Edit item id → Monaco command */
const editorCommands = {
    undo: 'undo',
    redo: 'redo',
    cut: 'editor.action.clipboardCutAction',
    copy: 'editor.action.clipboardCopyAction',
    paste: 'editor.action.clipboardPasteAction',
    'select-all': 'editor.action.selectAll',
} as const;

/** Runs an Edit item on the focused field: Monaco through its own commands, anything else natively */
async function edit(command: keyof typeof editorCommands) {
    if (document.activeElement?.closest('.monaco-editor')) {
        // Already loaded: the editor has focus
        const { monaco } = await import('@/lib/monaco');
        const editor = monaco.editor.getEditors().find((e) => e.hasTextFocus());
        if (editor) return editor.trigger('menu', editorCommands[command], null);
    }
    if (command === 'paste') document.execCommand('insertText', false, await navigator.clipboard.readText());
    else document.execCommand(command === 'select-all' ? 'selectAll' : command);
}

export function createActions(openConnect: () => void): Actions {
    const ui = useUi.getState;
    return {
        'new-connection': openConnect,
        ...(isTauri && { exit: () => void getCurrentWindow().close(), 'check-updates': () => void checkForUpdates(true) }),
        ...Object.fromEntries(Object.keys(editorCommands).map((id) => [id, () => void edit(id as keyof typeof editorCommands)])),
        ...Object.fromEntries(views.map(({ value }) => [`view-${value}`, () => ui().setView(value)])),
        'command-palette': () => ui().setPaletteOpen(!ui().paletteOpen),
        settings: () => ui().showSettings(),
        shortcuts: () => ui().showSettings('shortcuts'),
        'toggle-sidebar': () => ui().toggleSidebar(),
        'toggle-inspector': () => ui().toggleInspector(),
        ...Object.fromEntries(themes.map(({ value }) => [`theme-${value}`, () => ui().setTheme(value)])),
        ...Object.fromEntries(motions.map(({ value }) => [`motion-${value}`, () => ui().setMotion(value)])),
        'new-query': () => useQuery.getState().newQuery(),
        'open-file': () => void openSqlFile(),
        // A table tab's Save shows the Changes panel first; its Save buttons write the edits
        save: () => {
            const { activeTab, queries, tables } = useQuery.getState();
            if (tables.some((t) => t.id === activeTab)) ui().setChangesOpen(true);
            else if (queries.some((q) => q.id === activeTab)) void saveSqlFile(activeTab);
        },
        'close-tab': () => {
            const { activeTab, requestClose } = useQuery.getState();
            requestClose([activeTab]);
        },
        ...(isTauri && { 'close-window': () => void getCurrentWindow().close() }),
        run: () => void useQuery.getState().run(),
        stop: () => useQuery.getState().stop(),
        explain: () => void useQuery.getState().explain(),
        'explain-analyze': () => void useQuery.getState().explain(true),
        format: () => void formatEditor(),
    };
}

/** Runs items picked in the native macOS menu */
export function useNativeMenu(actions: Actions) {
    useEffect(() => {
        if (!isMac || !isTauri) return;
        // Same name as MENU_EVENT in src-tauri/src/chrome.rs
        const unlisten = listen<string>('menu', (event) => actions[event.payload]?.());
        // The native menu's Run is ⌘ Enter; Ctrl+Enter runs too, outside the editor as well (the
        // editor binds it itself and marks the event handled, so it doesn't run twice)
        function onKeyDown(event: KeyboardEvent) {
            if (event.ctrlKey && !event.metaKey && event.key === 'Enter' && !event.defaultPrevented) {
                event.preventDefault();
                actions.run?.();
            }
        }
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            void unlisten.then((stop) => stop());
        };
    }, [actions]);
}

function matches(keys: string, event: KeyboardEvent) {
    const parts = keys.split('+');
    const key = parts.pop()!;
    return (
        event.ctrlKey === parts.includes('Ctrl') &&
        event.shiftKey === parts.includes('Shift') &&
        event.altKey === parts.includes('Alt') &&
        event.key.toLowerCase() === key.toLowerCase()
    );
}

/** A menu item with a keyboard shortcut */
export const hasKeys = (entry: MenuEntry): entry is MenuItem & { keys: string } => entry !== 'separator' && 'keys' in entry && !!entry.keys;

const boundItems = menus
    .flatMap((menu) => menu.entries)
    .filter(hasKeys)
    .filter((item) => !item.typing);

/** The in-app menu's shortcuts, app-wide. macOS needs none: its native menu owns them. */
export function useMenuShortcuts(actions: Actions) {
    useEffect(() => {
        function onKeyDown(event: KeyboardEvent) {
            // Every bound shortcut uses Ctrl; skip plain typing. defaultPrevented: the editor handled it
            // (Ctrl+Enter runs the query from Monaco)
            if (!event.ctrlKey || event.defaultPrevented) return;
            const item = boundItems.find((item) => matches(item.keys, event));
            const action = item && actions[item.id];
            if (!action) return;
            event.preventDefault();
            action();
        }
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [actions]);
}

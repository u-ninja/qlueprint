import { useEffect, useId, useState, type ReactNode } from 'react';
import { appDataDir, join } from '@tauri-apps/api/path';
import { disable, enable, isEnabled } from '@tauri-apps/plugin-autostart';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { SearchSelect } from '@/components/ui/search-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { GroupRow } from '@/components/ui/group';
import { Switch } from '@/components/ui/switch';
import { hasKeys, menus, motions, themes } from '@/components/shell/menu';
import { checkForUpdates, useUpdates } from '@/stores/updates';
import { useUi } from '@/stores/ui';
import { errorMessage } from '@/stores/connections';
import { useHistory } from '@/stores/history';
import { motion as motionSetting } from '@/lib/spring';
import { isTauri, shortcutLabel, version } from '@/lib/utils';
import { commands, type InstalledFont } from '@/bindings';
import { choiceOf, choiceValue, CUSTOM, defaultFont, fontOptions, fonts, isInstalled, type FontSlot } from '@/lib/fonts';

/** In page order; the sidebar lists them and Help › Keyboard shortcuts opens `shortcuts` */
export const settingsSections = [
    { id: 'appearance', title: 'Appearance' },
    { id: 'background', title: 'Background' },
    { id: 'updates', title: 'Updates' },
    { id: 'data', title: 'Data & privacy' },
    { id: 'shortcuts', title: 'Keyboard shortcuts' },
] as const;
type SectionId = (typeof settingsSections)[number]['id'];
const anchor = (id: string) => `settings-${id}`;

// Every menu item with a shortcut, under its menu's name
const shortcuts = menus.map(({ label, entries }) => ({ label, items: entries.filter(hasKeys) })).filter((m) => m.items.length);
const historyRetentionOptions = [
    { value: '7', label: '7 days' },
    { value: '30', label: '30 days' },
    { value: '90', label: '90 days' },
    { value: 'never', label: 'Never' },
];

/** A tile of the page: one panel with its heading inside. In a column of tiles the last one fills what's left */
function Section({ id, note, children }: { id: SectionId; note?: string; children: ReactNode }) {
    const heading = useId();
    return (
        <section id={anchor(id)} aria-labelledby={heading} data-slot="group" className="min-w-0 scroll-mt-4 rounded-xl pb-1 last:grow">
            <h2 id={heading} className="px-3 pt-2.5 pb-1 text-sm font-semibold">
                {settingsSections.find((s) => s.id === id)?.title}
            </h2>
            {note && <p className="px-3 pb-2 text-xs text-fg3">{note}</p>}
            {children}
        </section>
    );
}

function SelectRow<T extends string>({
    id,
    label,
    description,
    value,
    options,
    onChange,
}: {
    id: string;
    label: string;
    description: string;
    value: T;
    options: { value: T; label: string }[];
    onChange: (value: T) => void;
}) {
    return (
        <GroupRow wide label={label} hint={description} id={id}>
            <Select value={value} onValueChange={(v) => onChange(v as T)}>
                <SelectTrigger id={id} className="max-w-60 flex-none">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                    {options.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                            {o.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </GroupRow>
    );
}

const fontRows: { slot: FontSlot; label: string; description: string }[] = [
    { slot: 'interface', label: 'Interface font', description: 'Menus, panels, dialogs and buttons.' },
    { slot: 'data', label: 'Table data font', description: 'Cells in the results grid, the value panel and cell editors.' },
    { slot: 'sql', label: 'SQL font', description: 'The editor, SQL previews, file paths and code.' },
];

/** The fonts on this computer: null until a font menu first opens, and outside the app */
type Installed = InstalledFont[] | 'loading' | { error: string } | null;

/** The three font menus, sharing one reading of the computer's fonts */
function FontRows() {
    const [installed, setInstalled] = useState<Installed>(null);
    const read = () => {
        if (!isTauri || Array.isArray(installed) || installed === 'loading') return;
        setInstalled('loading');
        commands.listFonts().then(setInstalled, (e) => setInstalled({ error: errorMessage(e) }));
    };
    return fontRows.map((row) => <FontRow key={row.slot} installed={installed} onOpen={read} {...row} />);
}

function FontRow({ slot, label, description, installed, onOpen }: (typeof fontRows)[number] & { installed: Installed; onOpen: () => void }) {
    const choice = useUi((s) => s.fonts[slot]);
    const { setFont } = useUi.getState();
    const field = `settings-font-${slot}`;
    const { id, name } = choice;
    const missing = id === CUSTOM && name !== '' && !isInstalled(name);
    const usual = slot === 'data' ? 'the interface font' : defaultFont(slot).label;
    // Until the list is read, it holds just the chosen font of this computer, so the menu can name it
    const local = Array.isArray(installed) ? installed : id === CUSTOM && !missing ? [{ family: name, monospace: false }] : [];
    const open = () => {
        onOpen();
        // Each included font is drawn in itself: a few local files, read once
        fonts.forEach((f) => void f.load());
    };
    return (
        <GroupRow
            wide
            label={label}
            hint={
                <>
                    {description}
                    {missing && (
                        <span role="status" className="block text-danger">
                            “{name}” isn’t installed any more, so {usual} is used.
                        </span>
                    )}
                </>
            }
            id={field}
        >
            <SearchSelect
                id={field}
                value={choiceValue(choice)}
                onValueChange={(value) => setFont(slot, choiceOf(value))}
                onOpen={open}
                options={fontOptions(slot, local)}
                placeholder={name}
                heading={label}
                status={
                    installed === 'loading' ? 'Reading the fonts on this computer…' : installed && 'error' in installed ? installed.error : undefined
                }
                className="max-w-60 flex-none"
                contentClassName="w-72"
            />
        </GroupRow>
    );
}

/** A file the app keeps, with a button that shows it in Finder / Explorer */
function PathRow({ label, description, path }: { label: string; description: string; path: string | null }) {
    return (
        <GroupRow
            wide
            label={label}
            hint={
                <>
                    {description}
                    <code className="mt-0.5 block truncate font-mono text-xs text-fg4" title={path ?? undefined}>
                        {path ?? '…'}
                    </code>
                </>
            }
        >
            <Button variant="ghost" disabled={!path} onClick={() => path && void revealItemInDir(path)} className="flex-none">
                Show
            </Button>
        </GroupRow>
    );
}

export function SettingsPage() {
    const theme = useUi((s) => s.theme);
    const motion = useUi((s) => s.motion);
    const strongOutlines = useUi((s) => s.strongOutlines);
    const checkUpdates = useUi((s) => s.checkUpdates);
    const section = useUi((s) => s.settingsSection);
    const checking = useUpdates((s) => s.checking);
    const retentionDays = useHistory((s) => s.retentionDays);
    const setRetentionDays = useHistory((s) => s.setRetentionDays);

    // A section asked for from the sidebar or the Help menu: scrolled to once it has rendered, then cleared
    useEffect(() => {
        if (!section) return;
        document.getElementById(anchor(section))?.scrollIntoView({ block: 'start', behavior: motionSetting() === 'off' ? 'auto' : 'smooth' });
        useUi.setState({ settingsSection: null });
    }, [section]);

    // shortcut: the file names copy saved::FILE and audit::FILE in src-tauri; return them from a command if either moves
    const [paths, setPaths] = useState<{ connections: string; audit: string } | null>(null);
    useEffect(() => {
        if (!isTauri) return;
        void appDataDir()
            .then((dir) => Promise.all([join(dir, 'connections.json'), join(dir, 'audit.db')]))
            .then(([connections, audit]) => setPaths({ connections, audit }));
    }, []);

    // Whether the OS starts QluePrint at login (hidden in the tray); null until it answers
    const [atLogin, setAtLogin] = useState<boolean | null>(null);
    useEffect(() => {
        if (isTauri) void isEnabled().then(setAtLogin, () => setAtLogin(false));
    }, []);
    const toggleLogin = (on: boolean) => {
        setAtLogin(on);
        (on ? enable() : disable()).catch(() => setAtLogin(!on));
    };

    const { setTheme, setStrongOutlines, setMotion, setCheckUpdates } = useUi.getState();
    return (
        <main aria-label="Settings" className="h-full min-w-0 overflow-y-auto bg-editor">
            {/* Tiles that fill the width from the top: one column, then two with the shortcuts under them, then all
                three side by side. Sized by the page itself, since the sidebar can be hidden or dragged wider */}
            <div className="@container p-5">
                <div className="grid gap-3 @3xl:grid-cols-2 @min-[80rem]:grid-cols-[1fr_1fr_1.15fr]">
                    <div className="flex min-w-0 flex-col gap-3">
                        <Section id="appearance">
                            <SelectRow
                                id="settings-theme"
                                label="Theme"
                                description="Match system follows your OS light or dark mode."
                                value={theme}
                                options={themes}
                                onChange={setTheme}
                            />
                            <SelectRow
                                id="settings-motion"
                                label="Motion"
                                description="How panels, tabs and menus move. Reduced turns animation off."
                                value={motion}
                                options={motions}
                                onChange={setMotion}
                            />
                            <FontRows />
                            <GroupRow wide id="settings-outlines" label="Stronger outlines" hint="Draws a clear edge around every field">
                                <Switch checked={strongOutlines} onCheckedChange={setStrongOutlines} />
                            </GroupRow>
                        </Section>
                        <Section id="background">
                            <GroupRow
                                wide
                                id="settings-start-at-login"
                                label="Start at login"
                                hint="Opens QluePrint hidden in the tray when you sign in."
                            >
                                <Switch checked={atLogin ?? false} disabled={!isTauri || atLogin === null} onCheckedChange={toggleLogin} />
                            </GroupRow>
                        </Section>
                    </div>
                    <div className="flex min-w-0 flex-col gap-3">
                        <Section id="updates">
                            <GroupRow
                                wide
                                label={`QluePrint ${version}`}
                                hint="New releases come from GitHub and are checked against the app’s signing key."
                            >
                                <Button
                                    variant="ghost"
                                    disabled={!isTauri || checking}
                                    onClick={() => void checkForUpdates(true)}
                                    className="flex-none"
                                >
                                    {checking ? 'Checking…' : 'Check now'}
                                </Button>
                            </GroupRow>
                            <GroupRow
                                wide
                                id="settings-check-updates"
                                label="Check for updates on launch"
                                hint="When a new release is out, QluePrint asks whether to install it."
                            >
                                <Switch checked={checkUpdates} onCheckedChange={setCheckUpdates} />
                            </GroupRow>
                        </Section>
                        <Section
                            id="data"
                            note="Everything stays on this computer, and QluePrint sends no telemetry. Passwords and sign-ins are kept in your system’s credential store, not in these files."
                        >
                            <PathRow
                                label="Saved connections"
                                description="Hosts, users and options for each connection."
                                path={paths?.connections ?? null}
                            />
                            <PathRow
                                label="Audit log"
                                description="Every connection and statement the app ran, chained by hash."
                                path={paths?.audit ?? null}
                            />
                            <SelectRow
                                id="settings-history-retention"
                                label="Query history retention"
                                description="Older entries are removed when they expire or when you shorten this period."
                                value={retentionDays === null ? 'never' : String(retentionDays)}
                                options={historyRetentionOptions}
                                onChange={(value) => setRetentionDays(value === 'never' ? null : Number(value))}
                            />
                        </Section>
                    </div>
                    <div className="flex min-w-0 flex-col @3xl:col-span-2 @min-[80rem]:col-span-1">
                        <Section id="shortcuts">
                            <div className="columns-[14rem] gap-6 px-3">
                                {shortcuts.map((menu) => (
                                    <div key={menu.label} className="break-inside-avoid pb-3">
                                        <h3 className="pt-1 text-xs text-fg3">{menu.label}</h3>
                                        <dl className="divide-y divide-line">
                                            {menu.items.map((item) => (
                                                <div key={item.id} className="flex min-h-8 items-center justify-between gap-3">
                                                    <dt className="truncate">{item.label.replace(/…$/, '')}</dt>
                                                    <dd className="flex-none">
                                                        <Kbd>{shortcutLabel(item.keys)}</Kbd>
                                                    </dd>
                                                </div>
                                            ))}
                                        </dl>
                                    </div>
                                ))}
                            </div>
                        </Section>
                    </div>
                </div>
            </div>
        </main>
    );
}

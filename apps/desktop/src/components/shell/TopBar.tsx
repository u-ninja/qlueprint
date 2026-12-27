import { useMemo, useRef } from 'react';
import { SystemIcon, DarkIcon, SidebarIcon, SearchIcon, LightIcon, type Icon as Glyph } from '@/lib/icons';
import { useUi, type Theme } from '@/stores/ui';
import { auth } from '@/lib/auth';
import { cn, count, isMac, isTauri, saveShortcut, shortcutLabel } from '@/lib/utils';
import { Kbd } from '@/components/ui/kbd';
import { Button } from '@/components/ui/button';
import { Menubar, MenubarContent, MenubarMenu, MenubarRadioGroup, MenubarRadioItem, MenubarTrigger } from '@/components/ui/menubar';
import { totalEdits, useQuery } from '@/stores/query';
import { useSchemaEdit } from '@/stores/schema-edit';
import { AppMenu } from './AppMenu';
import { ConnectDialog } from './ConnectDialog';
import { createActions, useNativeMenu } from './menu';
import { WindowControls } from './WindowControls';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';
import { CommandPalette } from './CommandPalette';
import { ConnectionMenu } from './ConnectionMenu';
import { DatabaseMenu } from './DatabaseMenu';
import { UpdateButton } from './UpdateButton';
import { WhatsNew } from './WhatsNew';
import mark from '@/assets/qlueprint-mark.svg';

const themes: { value: Theme; label: string; icon: Glyph }[] = [
    { value: 'light', label: 'Light', icon: LightIcon },
    { value: 'dark', label: 'Dark', icon: DarkIcon },
    { value: 'system', label: 'Match system', icon: SystemIcon },
];

// Windows and Linux: the window has no OS title bar, so this draws the menu and window buttons.
// macOS: the native menu sits in the screen's menu bar and the traffic lights overlay the left edge.
const ownControls = isTauri && !isMac;

/** Unsaved table edits, everywhere: the count, and a click that shows or hides the Changes panel */
function ChangesButton() {
    // A primitive: a selector returning a new object each time would re-render on every store change
    // Row edits and schema edits waiting to be applied
    const total = useQuery(totalEdits) + useSchemaEdit((s) => Object.values(s.changes).reduce((n, list) => n + list.length, 0));
    const open = useUi((s) => s.changesOpen);
    const setChangesOpen = useUi((s) => s.setChangesOpen);
    const label = total ? count(total, 'unsaved change') : 'No unsaved changes';

    return (
        <button
            type="button"
            onClick={() => setChangesOpen(!open)}
            aria-label={`Changes: ${label}`}
            aria-pressed={open}
            title={total ? `${label} · ${saveShortcut} in a table also opens them` : label}
            className={cn(
                'flex h-(--control) items-center gap-1.5 rounded-md px-2 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/70',
                // Pending edits tint it amber
                // The edge is only for those who ask for stronger outlines
                total
                    ? 'bg-pencil-soft text-pencil-text inset-ring-pencil hover:bg-pencil/20 in-data-outlines:inset-ring-1'
                    : 'text-fg3 hover:bg-hover hover:text-foreground aria-pressed:bg-hover',
            )}
        >
            Changes
            {total > 0 && <span>{total.toLocaleString()}</span>}
        </button>
    );
}

/** Ctrl+B's button */
function SidebarToggle() {
    const open = useUi((s) => s.sidebarOpen);
    const label = open ? 'Hide sidebar' : 'Show sidebar';
    return (
        <button
            type="button"
            onClick={() => useUi.getState().toggleSidebar()}
            aria-label={label}
            title={`${label} (${shortcutLabel('Ctrl+B')})`}
            className="grid size-(--control) flex-none place-items-center rounded-md text-fg3 transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
        >
            <SidebarIcon className="size-4" aria-hidden />
        </button>
    );
}

export function TopBar() {
    const theme = useUi((s) => s.theme);
    const setTheme = useUi((s) => s.setTheme);
    const current = themes.find((t) => t.value === theme)!;
    const session = auth.useSession();
    const connectTrigger = useRef<HTMLButtonElement>(null);
    const actions = useMemo(() => createActions(() => connectTrigger.current?.click()), []);
    useNativeMenu(actions);

    return (
        // "deep": empty space and plain text anywhere in the bar drag the window; controls don't
        <header
            data-tauri-drag-region="deep"
            className={cn('flex h-11 flex-none items-center gap-2 pl-3.5 select-none max-[1000px]:gap-1', ownControls ? 'pr-0' : 'pr-2.5')}
        >
            {/* Room for the traffic lights, placed by src-tauri/src/chrome.rs */}
            {isTauri && isMac && <div className="w-[58px] flex-none" aria-hidden />}
            <div className="flex flex-none items-center gap-2 font-semibold">
                {/* The app icon's mark, cropped to its tile (docs/brand/qlueprint-favicon.svg) */}
                <img src={mark} alt="" width={20} height={20} className="size-5" draggable={false} />
                {/* Room goes to the connection and database on a narrow window */}
                <span className="max-[1100px]:sr-only">QluePrint</span>
            </div>
            {!isMac && <AppMenu actions={actions} />}
            <SidebarToggle />
            <WorkspaceSwitcher />
            <ConnectionMenu />
            <DatabaseMenu />
            {!session.data && (
                <span className="flex min-w-0 items-center gap-1.5 text-xs text-fg3 max-[1240px]:hidden">
                    <span className="size-1.5 flex-none rounded-full bg-fg4" aria-hidden />
                    <span className="truncate">Offline · No account required</span>
                </span>
            )}

            {/* Opens the command palette; centred in the space between the two sides, and the first to shrink */}
            <div className="@container flex min-w-7 flex-[1_100_0%] justify-center">
                <button
                    type="button"
                    onClick={() => useUi.getState().setPaletteOpen(true)}
                    aria-label="Search tables, queries, commands"
                    title={`Search tables, queries, commands (${shortcutLabel('Ctrl+K')})`}
                    className="flex h-(--control) w-full max-w-[280px] items-center gap-2 rounded-md field-box px-2.5 text-[14px] text-fg3 outline-none @max-[120px]:w-7 @max-[120px]:justify-center @max-[120px]:px-0"
                >
                    <SearchIcon className="size-4 flex-none" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-left @max-[120px]:hidden">Search</span>
                    <Kbd className="flex-none @max-[260px]:hidden">{shortcutLabel('Ctrl+K')}</Kbd>
                </button>
            </div>
            <CommandPalette actions={actions} />

            <div className={cn('flex flex-none items-center gap-2', ownControls && 'pr-1')}>
                <UpdateButton />
                <WhatsNew />
                <ChangesButton />
                <Menubar role="presentation" className="h-auto border-0 p-0">
                    <MenubarMenu>
                        <MenubarTrigger asChild role="button">
                            <Button variant="ghost" size="icon" aria-label={`Theme: ${current.label}`} title={`Theme: ${current.label}`}>
                                <current.icon aria-hidden />
                            </Button>
                        </MenubarTrigger>
                        <MenubarContent align="end" alignOffset={0} sideOffset={4}>
                            <MenubarRadioGroup value={theme} onValueChange={(v) => setTheme(v as Theme)}>
                                {themes.map(({ value, label }) => (
                                    <MenubarRadioItem key={value} value={value}>
                                        {label}
                                    </MenubarRadioItem>
                                ))}
                            </MenubarRadioGroup>
                        </MenubarContent>
                    </MenubarMenu>
                </Menubar>
                {/* shortcut: accounts are hidden until sign-in ships; put back <AccountButton /> to show it */}
            </div>
            {ownControls && <WindowControls />}
            {/* shortcut: File › New connection opens the dialog through this hidden trigger; give
          ConnectDialog open/onOpenChange props once the MySQL branch has landed */}
            <ConnectDialog>
                <button ref={connectTrigger} hidden tabIndex={-1} />
            </ConnectDialog>
        </header>
    );
}

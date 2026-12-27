import { HistoryIcon, AuditIcon, ServersIcon, SettingsIcon, type Icon as Glyph } from '@/lib/icons';
import { useUi, type View } from '@/stores/ui';
import { LocalServers } from '@/components/local/LocalServers';
import { settingsSections } from '@/components/settings/SettingsPage';
import { cn } from '@/lib/utils';
import { Explorer } from './Explorer';
import { HistorySidebar } from './HistorySidebar';
import { views } from './menu';
import { chosen } from './tree';

/** Where the sidebar can go besides the tables: words at its foot, in this order */
const places: [View, Glyph][] = [
    ['history', HistoryIcon],
    ['servers', ServersIcon],
    ['audit', AuditIcon],
    ['settings', SettingsIcon],
];
const label = (view: View) => views.find((v) => v.value === view)!.label;

const linkClass =
    'flex h-(--control) items-center rounded-md px-1.5 text-fg2 transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70';

export function Sidebar() {
    const view = useUi((s) => s.view);
    const workspaceId = useUi((s) => s.workspace);
    const setView = useUi((s) => s.setView);
    const tables = view === 'workspace';

    return (
        <aside aria-label={tables ? 'Tables' : label(view)} className="flex h-full min-h-0 flex-col">
            {!tables && (
                <div className="flex h-10 flex-none items-center gap-1 px-2">
                    <button
                        type="button"
                        onClick={(e) => {
                            // This button goes with the view: focus moves to the foot entry it came from
                            const entry = e.currentTarget.closest('aside')?.querySelector<HTMLElement>('[aria-current=page]');
                            entry?.focus();
                            setView('workspace');
                        }}
                        className={linkClass}
                    >
                        Tables
                    </button>
                    <h2 className="min-w-0 truncate px-1 font-medium">{label(view)}</h2>
                </div>
            )}
            <div data-scroll className="flex min-h-0 flex-1 flex-col overflow-auto">
                {tables && <Explorer />}
                {view === 'servers' && <LocalServers />}
                {view === 'history' && <HistorySidebar key={workspaceId} />}
                {view === 'settings' && (
                    <nav aria-label="Settings sections" className="flex flex-col gap-0.5 px-2">
                        {settingsSections.map((s) => (
                            <button
                                key={s.id}
                                type="button"
                                onClick={() => useUi.getState().showSettings(s.id)}
                                className={cn(linkClass, 'flex-none text-left')}
                            >
                                {s.title}
                            </button>
                        ))}
                    </nav>
                )}
                {view === 'audit' && (
                    <p className="px-3.5 py-3 text-fg3">
                        Every connection and query, recorded on this machine. Passwords and result rows are never written to it, and each entry is
                        chained by hash, so an edited log fails the integrity check.
                    </p>
                )}
            </div>
            <nav aria-label="More" className="flex flex-none flex-col px-1.5 py-1.5">
                {places.map(([place, Icon]) => (
                    <button
                        key={place}
                        type="button"
                        aria-current={view === place ? 'page' : undefined}
                        // Choosing the one on show goes back to the tables
                        onClick={() => setView(view === place ? 'workspace' : place)}
                        className={cn(linkClass, 'gap-2', view === place && chosen)}
                    >
                        <Icon className="size-4 flex-none text-fg3" aria-hidden />
                        {label(place)}
                    </button>
                ))}
            </nav>
        </aside>
    );
}

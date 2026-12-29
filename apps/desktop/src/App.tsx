import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
    useDefaultLayout,
    type GroupImperativeHandle,
    type Layout,
    type LayoutChangedMeta,
    type PanelImperativeHandle,
} from 'react-resizable-panels';
import { TableInspector } from '@/components/inspector/TableInspector';
import { ChangesPanel } from '@/components/workspace/ChangesPanel';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Sidebar } from '@/components/shell/Sidebar';
import { TopBar } from '@/components/shell/TopBar';
import { Workspace } from '@/components/shell/Workspace';
import { AuditLog } from '@/components/audit/AuditLog';
import { SettingsPage } from '@/components/settings/SettingsPage';
import { CreateLocalDialog } from '@/components/local/CreateLocalDialog';
import { SchemaEditDialog } from '@/components/diagram/SchemaEditDialog';
import { ImportDialog } from '@/components/workspace/ImportDialog';
import { DatabaseDialog } from '@/components/shell/DatabaseDialog';
import { HostKeyDialog } from '@/components/shell/HostKeyDialog';
import { useUi } from '@/stores/ui';
import { useQuery } from '@/stores/query';
import { clamp01, Enter, useSpring } from '@/lib/spring';
import { cn } from '@/lib/utils';

type Side = 'sidebar' | 'inspector';
const sides: Side[] = ['sidebar', 'inspector'];
const panelIds = ['sidebar', 'main', 'inspector'];

type Shared = {
    group: RefObject<GroupImperativeHandle | null>;
    main: RefObject<HTMLDivElement | null>;
    /** Each side's last open size, % of the group: where it reopens to, and what a closed side saves as */
    openPct: RefObject<Partial<Record<Side, number>>>;
    /** How far each side is from its layout size this frame, in %: the main panel takes it up */
    lag: RefObject<Record<Side, number>>;
};

/**
 * A side panel that springs open and shut. It stays mounted as a collapsible Panel; the library's
 * layout jumps once (resize at the start of opening, collapse at the end of closing) and in between
 * the spring writes flex-grow on this panel and the main one, keeping their sum fixed so only the
 * main area reflows and every frame ends on the values React already holds
 */
function SidePanel({
    id,
    side,
    open,
    defaultSize,
    contentKey,
    shared,
    onDragClosed,
    children,
}: {
    id: Side;
    side: 'left' | 'right';
    open: boolean;
    /** px, used until the panel has a remembered size */
    defaultSize: number;
    /** A new key while open slides the new content in without moving the panel */
    contentKey?: string;
    shared: Shared;
    /** The handle dragged (or Enter pressed on it) past the panel's minimum: it collapsed on its own */
    onDragClosed: () => void;
    children: ReactNode;
}) {
    const panel = useRef<PanelImperativeHandle>(null);
    const el = useRef<HTMLDivElement>(null);
    const box = useRef<HTMLDivElement>(null);
    const run = useRef<{ size: number } | null>(null);
    // The state the panel last came to rest in: content stays rendered until a close settles
    const [rest, setRest] = useState(open);
    const [initialSize] = useState(() => (open ? defaultSize : 0));
    const first = useRef(true);

    const spring = useSpring(
        (p, done) => {
            const r = run.current;
            const content = box.current;
            const panelEl = el.current;
            const main = shared.main.current;
            if (!r || !content || !panelEl || !main) return;
            if (done) {
                run.current = null;
                if (p === 0) panel.current?.collapse();
                content.style.cssText = '';
                (content.parentElement as HTMLElement).style.overflow = 'auto';
                setRest(p === 1);
            } else {
                content.style.opacity = String(clamp01(p));
                content.style.transform = `translateX(${(1 - p) * (side === 'left' ? -16 : 16)}px)`;
            }
            // Width can't overshoot without pushing the main area past its layout; the slide above carries the bounce
            const grow = done ? (p === 1 ? r.size : 0) : r.size * clamp01(p);
            const lag = shared.lag.current;
            lag[id] = done ? 0 : r.size - grow;
            panelEl.style.flexGrow = String(grow);
            main.style.flexGrow = String((shared.group.current?.getLayout().main ?? 0) + lag.sidebar + lag.inspector);
        },
        { eps: 0.001 },
    );

    useLayoutEffect(() => {
        const g = shared.group.current;
        const panelEl = el.current;
        const content = box.current;
        // The first call only snaps the spring: the panel mounted at its size
        if (first.current || !g || !panelEl || !content) {
            first.current = false;
            spring(open ? 1 : 0);
            return;
        }
        const pct = shared.openPct.current[id];
        if (open) panel.current?.resize(pct === undefined ? defaultSize : `${pct}%`);
        const size = g.getLayout()[id] ?? 0;
        const panels = [...(panelEl.parentElement?.children ?? [])].filter((c) => c.hasAttribute('data-panel')) as HTMLElement[];
        const px = (panels.reduce((n, c) => n + c.offsetWidth, 0) * size) / 100;
        run.current = { size };
        // Content keeps its open width while the panel's edge passes over it, so nothing rewraps per frame
        content.style.width = `${px}px`;
        (content.parentElement as HTMLElement).style.overflow = 'hidden';
        spring(open ? 1 : 0);
    }, [open]); // Only a change of open starts a move

    // Unseen until pointed at, except the line beside the right panel. Shut, the sidebar's handle is the sheet's left margin
    const handle = (
        <ResizableHandle
            className={cn(
                'data-[separator=active]:bg-primary data-[separator=hover]:bg-primary/40',
                side === 'left' ? 'bg-transparent' : 'bg-line',
                !open && !rest && (side === 'left' ? 'invisible w-2' : 'invisible'),
            )}
            disabled={!open}
        />
    );
    return (
        <>
            {side === 'right' && handle}
            <ResizablePanel
                id={id}
                panelRef={panel}
                elementRef={el}
                collapsible
                defaultSize={initialSize}
                minSize={id === 'sidebar' ? 200 : 240}
                maxSize={480}
                // The sidebar's content is pinned to its moving right edge, like a drawer
                // The right panel is the sheet's right end
                className={cn('flex', side === 'left' ? 'justify-end' : 'rounded-r-sheet bg-sheet')}
                onResize={(size) => {
                    if (size.asPercentage === 0 && open && !run.current) onDragClosed();
                }}
            >
                {/* inert: a closing panel can't be focused or read, and a closed one has nothing in it */}
                <div ref={box} inert={!open} className="h-full w-full flex-none">
                    {(open || rest) && (
                        <Enter key={contentKey} x={side === 'left' ? -16 : 16} skip={!(open && rest)} className="h-full">
                            {children}
                        </Enter>
                    )}
                </div>
            </ResizablePanel>
            {side === 'left' && handle}
        </>
    );
}

/** A docked inspector must leave the grid this much */
const GRID_MIN = 480;
const INSPECTOR = 300;

/** Whether the main area and the inspector together are too narrow to sit side by side */
function useNarrow(main: RefObject<HTMLDivElement | null>, area: RefObject<HTMLDivElement | null>) {
    const [narrow, setNarrow] = useState(false);
    useLayoutEffect(() => {
        const el = main.current;
        if (!el) return;
        // From the main area's left edge to the window's margin: the same whether the inspector is docked or not
        const resized = new ResizeObserver(() => {
            const right = area.current?.getBoundingClientRect().right ?? 0;
            setNarrow(right - 8 - el.getBoundingClientRect().left < GRID_MIN + INSPECTOR);
        });
        resized.observe(el);
        return () => resized.disconnect();
    }, [main, area]);
    return narrow;
}

/** The inspector over the grid on a narrow window: Escape closes it, and focus goes back where it came from */
function InspectorOverlay() {
    const box = useRef<HTMLDivElement>(null);
    const [opener] = useState(() => document.activeElement as HTMLElement | null);
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            // A field, menu or dialog elsewhere takes its own Escape first
            const from = e.target as HTMLElement;
            if (!box.current?.contains(from) && from.closest('input, textarea, [contenteditable], [role=dialog], [role=alertdialog], [role=menu]'))
                return;
            useUi.setState({ inspectorOpen: false });
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);
    useLayoutEffect(() => {
        const el = box.current;
        return () => {
            if (el?.contains(document.activeElement) && opener?.isConnected) opener.focus();
        };
    }, [opener]);
    return (
        <div ref={box} className="absolute top-0 right-2 bottom-2 z-30 overflow-hidden rounded-sheet surface-float" style={{ width: INSPECTOR }}>
            <Enter x={16} className="h-full">
                <TableInspector />
            </Enter>
        </div>
    );
}

// Opens straight into the workspace: no welcome screen, no sign-in wall, no loading screen
function App() {
    const sidebarOpen = useUi((s) => s.sidebarOpen);
    const view = useUi((s) => s.view);
    // One slot on the right: Changes stands in for the inspector while open, so the editor keeps its width
    const right = useUi((s) => (s.changesOpen ? 'changes' : s.inspectorOpen ? 'inspector' : null));
    const area = useRef<HTMLDivElement>(null);
    const main = useRef<HTMLDivElement>(null);
    const narrow = useNarrow(main, area);
    const overlaid = narrow && right === 'inspector';
    const docked = overlaid ? null : right;
    // What the right slot last showed, so a closing panel keeps its content until it's shut
    const [shown, setShown] = useState(right ?? 'inspector');
    if (docked && docked !== shown) setShown(docked);
    const fileError = useQuery((s) => s.fileError);
    // Saves panel sizes to localStorage so they come back on the next launch
    const layout = useDefaultLayout({ id: 'qc-workspace', panelIds, storage: localStorage });
    const shared: Shared = {
        group: useRef<GroupImperativeHandle>(null),
        main,
        openPct: useRef({}),
        lag: useRef({ sidebar: 0, inspector: 0 }),
    };
    // Saved layouts hold every side at its open size; a side closed at launch starts collapsed, its share given to main
    const [initialLayout] = useState(() => {
        const saved = layout.defaultLayout;
        if (!saved) return undefined;
        const open = { sidebar: sidebarOpen, inspector: right !== null };
        const next = { ...saved };
        for (const id of sides) {
            if (!(next[id] > 0)) return undefined;
            shared.openPct.current[id] = next[id];
            if (!open[id]) {
                next.main += next[id];
                next[id] = 0;
            }
        }
        return next;
    });
    const onLayoutChanged = (l: Layout, meta: LayoutChangedMeta) => {
        const next = { ...(meta.requestedLayout ?? l) };
        for (const id of sides) {
            const pct = shared.openPct.current[id];
            if (next[id] > 0) shared.openPct.current[id] = next[id];
            else if (pct) {
                next.main -= pct;
                next[id] = pct;
            }
        }
        layout.onLayoutChanged(next, { ...meta, requestedLayout: next });
    };

    return (
        <div className="flex h-full flex-col bg-shell">
            <TopBar />
            {fileError && (
                <div role="alert" className="mx-2 mb-2 flex flex-none items-center gap-3 rounded-md bg-danger-soft px-3 py-1.5 text-xs text-danger">
                    <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">{fileError}</span>
                    <button
                        type="button"
                        className="flex-none rounded-sm px-1.5 py-1 font-medium hover:bg-danger/10 focus-visible:outline-2 focus-visible:outline-ring"
                        onClick={() => useQuery.getState().setFileError(null)}
                    >
                        Dismiss
                    </button>
                </div>
            )}
            <div ref={area} className="relative flex min-h-0 flex-1 pr-2 pb-2">
                <ResizablePanelGroup orientation="horizontal" groupRef={shared.group} defaultLayout={initialLayout} onLayoutChanged={onLayoutChanged}>
                    <SidePanel
                        id="sidebar"
                        side="left"
                        open={sidebarOpen}
                        defaultSize={264}
                        shared={shared}
                        onDragClosed={() => useUi.setState({ sidebarOpen: false })}
                    >
                        <Sidebar />
                    </SidePanel>
                    <ResizablePanel
                        id="main"
                        elementRef={shared.main}
                        minSize={docked === 'inspector' ? GRID_MIN : 360}
                        className={cn('rounded-l-sheet bg-sheet', docked === null && 'rounded-r-sheet')}
                    >
                        {/* The audit log and settings take the whole area; every other view keeps the editor here */}
                        {view === 'audit' ? <AuditLog /> : view === 'settings' ? <SettingsPage /> : <Workspace />}
                    </ResizablePanel>
                    <SidePanel
                        id="inspector"
                        side="right"
                        open={docked !== null}
                        defaultSize={shown === 'changes' ? 340 : 300}
                        contentKey={shown}
                        shared={shared}
                        onDragClosed={() => useUi.setState({ changesOpen: false, inspectorOpen: false })}
                    >
                        {shown === 'changes' ? <ChangesPanel /> : <TableInspector />}
                    </SidePanel>
                </ResizablePanelGroup>
                {overlaid && <InspectorOverlay />}
            </div>
            {/* Opened from the sidebar, the welcome screen and Local servers */}
            <CreateLocalDialog />
            {/* Opened from a graph, the inspector or a table's grid */}
            <SchemaEditDialog />
            {/* Opened from the explorer's menus */}
            <DatabaseDialog />
            {/* Opened from a table's menu in the explorer and a table tab's toolbar */}
            <ImportDialog />
            {/* Asked by any connect that reaches an SSH server for the first time */}
            <HostKeyDialog />
        </div>
    );
}

export default App;

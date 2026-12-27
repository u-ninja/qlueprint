import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import type { TreeRow } from '@/lib/tree-rows';

/** Every tree row is h-7 */
const ROW_HEIGHT = 28;

/**
 * Renders the rows in view of the sidebar's scroll area. The first, last and focused rows (with the
 * focused one's neighbours) stay mounted too, so Tab walks the whole list and a menu or dialog can
 * give focus back
 */
export function TreeList({ rows, filter, children }: { rows: TreeRow[]; filter: string; children: (row: TreeRow) => ReactNode }) {
    const list = useRef<HTMLUListElement>(null);
    const [scroller, setScroller] = useState<HTMLElement | null>(null);
    // How far down the scroll area the list starts
    const [margin, setMargin] = useState(0);
    const [focused, setFocused] = useState<string | null>(null);
    const focusedAt = useMemo(() => (focused === null ? -1 : rows.findIndex((r) => r.key === focused)), [rows, focused]);

    // A new database (this mounts again) or filter starts at the top
    useLayoutEffect(() => {
        const area = list.current?.closest<HTMLElement>('[data-scroll]');
        if (!list.current || !area) return;
        area.scrollTop = 0;
        setScroller(area);
        setMargin(list.current.getBoundingClientRect().top - area.getBoundingClientRect().top);
    }, [filter]);

    const rangeExtractor = useCallback(
        (range: Range) => {
            const shown = new Set(defaultRangeExtractor(range));
            for (const i of [0, focusedAt - 1, focusedAt, focusedAt + 1, range.count - 1]) if (i >= 0 && i < range.count) shown.add(i);
            return [...shown].sort((a, b) => a - b);
        },
        [focusedAt],
    );
    const virtualizer = useVirtualizer({
        count: rows.length,
        getScrollElement: () => scroller,
        estimateSize: () => ROW_HEIGHT,
        getItemKey: useCallback((i: number) => rows[i].key, [rows]),
        overscan: 8,
        scrollMargin: margin,
        rangeExtractor,
    });

    return (
        <ul ref={list} aria-label="Tables" className="relative flex-none" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
                const row = rows[item.index];
                return (
                    <li
                        key={item.key}
                        aria-level={row.level}
                        aria-posinset={row.pos}
                        aria-setsize={row.size}
                        onFocus={() => setFocused(row.key)}
                        // scroll-mt: a focused row scrolls clear of the sticky filter box
                        className="absolute inset-x-0 top-0 px-1.5 [&_button]:scroll-mt-12"
                        style={{ transform: `translateY(${item.start - margin}px)` }}
                    >
                        {children(row)}
                    </li>
                );
            })}
        </ul>
    );
}

/**
 * While something is dragged, its cursor holds wherever the pointer goes: index.css reads data-drag and
 * --drag-cursor on <html>. Set from here because the CSS-only way, `html:has(…) *`, made the browser recheck
 * the whole page on every change and nearly halved the grid's scrolling speed
 */
const held: Record<string, string> = { 'col-resize': 'col-resize', 'row-resize': 'row-resize', crosshair: 'crosshair', grab: 'grabbing' };

let dragged: string | undefined;

/** Panel dividers answer a little outside their line, so the library's own mark says when one is pointed at */
function divider() {
    const on = document.querySelector('[data-separator="active"], [data-separator="hover"]');
    return on && (on.getAttribute('aria-orientation') === 'horizontal' ? 'row-resize' : 'col-resize');
}

function show() {
    const cursor = dragged ?? divider();
    const { dataset, style } = document.documentElement;
    if (cursor) {
        style.setProperty('--drag-cursor', cursor);
        dataset.drag = '';
    } else delete dataset.drag;
}

/** Holds `cursor` until `release`, for a drag whose start this file can't see */
export function hold(cursor: string) {
    dragged = cursor;
    show();
}

export function release() {
    if (!dragged) return;
    dragged = undefined;
    show();
}

export function holdDragCursors() {
    const capture = { capture: true };
    addEventListener(
        'pointerdown',
        (e) => {
            if (e.button !== 0 || !(e.target instanceof Element)) return;
            dragged = held[getComputedStyle(e.target).cursor];
            if (dragged) show();
        },
        capture,
    );
    for (const end of ['pointerup', 'pointercancel', 'blur']) addEventListener(end, release, capture);
    new MutationObserver(show).observe(document.body, { subtree: true, attributeFilter: ['data-separator'] });
}

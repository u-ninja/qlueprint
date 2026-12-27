import { useRef, type PointerEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { hold, release } from '@/lib/drag-cursor';
import { motion } from '@/lib/spring';
import { useQuery } from '@/stores/query';

// A press that moves less than this is a click
const THRESHOLD = 5;
// Dragging this close to an end of the strip scrolls it, by this much a frame
const EDGE = 32;
const SCROLL = 8;

/**
 * Drags tabs along the strip; the others make room as it passes their middle. Pointer events, because
 * the window takes over HTML drag and drop on Windows, to receive dropped files. Escape puts it back.
 * Tabs are the strip's children with `data-tab`.
 */
export function useTabDrag(strip: RefObject<HTMLElement | null>) {
    const stop = useRef<() => void>(undefined);

    return (e: PointerEvent<HTMLElement>, id: string) => {
        const el = e.currentTarget;
        const list = strip.current;
        // Touch scrolls the strip; the close button and the rename field keep their own clicks
        if (!list || e.button !== 0 || e.pointerType === 'touch' || (e.target as Element).closest('[data-no-drag]')) return;
        stop.current?.();

        const startX = e.clientX;
        const grab = startX - el.getBoundingClientRect().left;
        const before = useQuery.getState().tabOrder;
        let x = startX;
        let frame = 0;

        const tabs = () => [...list.querySelectorAll<HTMLElement>(':scope > [data-tab]')];
        const middle = (t: HTMLElement) => t.offsetLeft + t.offsetWidth / 2;
        const swap = (other: HTMLElement) => {
            const was = other.offsetLeft;
            // Its old offset would push it past the end of the strip for a moment, from its new place
            el.style.transform = '';
            flushSync(() => useQuery.getState().moveTab(id, other.dataset.tab!));
            if (motion() !== 'off')
                other.animate([{ transform: `translateX(${was - other.offsetLeft}px)` }, { transform: 'none' }], {
                    duration: 140,
                    easing: 'ease-out',
                });
        };

        const follow = () => {
            frame = requestAnimationFrame(follow);
            if (!el.isConnected) return end();
            const box = list.getBoundingClientRect();
            if (x < box.left + EDGE) list.scrollLeft -= SCROLL;
            else if (x > box.right - EDGE) list.scrollLeft += SCROLL;
            // offsetLeft ignores transforms, so neighbours still sliding are measured where they'll end up
            const all = tabs();
            const origin = all[0].offsetLeft;
            const last = all[all.length - 1];
            const content = box.left - list.scrollLeft - (list.offsetParent === el.offsetParent ? list.offsetLeft : 0);
            const left = Math.min(Math.max(x - grab - content, origin), last.offsetLeft + last.offsetWidth - el.offsetWidth);
            for (let at = all.indexOf(el); at + 1 < all.length && left + el.offsetWidth > middle(all[at + 1]); at++) swap(all[at + 1]);
            for (let at = all.indexOf(el); at > 0 && left < middle(all[at - 1]); at--) swap(all[at - 1]);
            el.style.transform = `translateX(${left - el.offsetLeft}px)`;
        };
        const move = (m: globalThis.PointerEvent) => {
            x = m.clientX;
            if (frame || Math.abs(x - startX) < THRESHOLD) return;
            el.dataset.dragging = '';
            hold('grabbing');
            frame = requestAnimationFrame(follow);
        };
        const cancel = (k: KeyboardEvent) => {
            if (k.key !== 'Escape' || !frame) return;
            k.preventDefault();
            k.stopPropagation();
            useQuery.setState({ tabOrder: before });
            end();
        };
        const events = new AbortController();
        const end = () => {
            cancelAnimationFrame(frame);
            events.abort();
            el.style.transform = '';
            delete el.dataset.dragging;
            release();
            stop.current = undefined;
        };
        stop.current = end;
        const { signal } = events;
        window.addEventListener('pointermove', move, { signal });
        window.addEventListener('pointerup', end, { signal });
        window.addEventListener('pointercancel', end, { signal });
        window.addEventListener('blur', end, { signal });
        window.addEventListener('keydown', cancel, { signal, capture: true });
    };
}

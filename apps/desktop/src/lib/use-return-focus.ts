import { useRef } from 'react';

/** For a dialog opened from a store, with no trigger for Radix to return focus to: gives it back to
 * whatever had it. Spread on the dialog's content, without `autoFocus` inside: that moves focus first */
export function useReturnFocus() {
    const opener = useRef<HTMLElement | null>(null);
    return {
        onOpenAutoFocus: () => {
            opener.current = document.activeElement as HTMLElement | null;
        },
        onCloseAutoFocus: (e: Event) => {
            e.preventDefault();
            opener.current?.focus();
        },
    };
}

import { useState, type FocusEvent, type MouseEvent } from 'react';

// Focus on its way to one of these mustn't add an error: it would move the button before the click lands
const BUTTONS = '[data-form-footer], [data-slot="dialog-close"]';

/**
 * Field errors shown once the person leaves a field, or presses the form's button. `errors` is what is
 * wrong right now, so a shown error clears as soon as the value is put right
 */
export function useFieldChecks<K extends string>(errors: Partial<Record<K, string | false>>) {
    const [left, setLeft] = useState<ReadonlySet<string>>(new Set());

    return {
        errorOf: (key: K): string | undefined => (left.has(key) && errors[key]) || undefined,
        /** Spread on the field; a select or checkbox takes only `data-check`, as opening it blurs it */
        field: (key: K) => ({
            'data-check': key,
            onBlur: (e: FocusEvent) => {
                if ((e.relatedTarget as Element | null)?.closest(BUTTONS)) return;
                setLeft((s) => new Set(s).add(key));
            },
        }),
        /** For the button: shows every error and focuses the first bad field that's on screen; false if one is */
        check(within: Element | null) {
            setLeft(new Set(Object.keys(errors)));
            const fields = within?.querySelectorAll<HTMLElement>('[data-check]') ?? [];
            const bad = [...fields].find((f) => errors[f.dataset.check as K]);
            bad?.focus();
            return !bad;
        },
        /** Spread on the element holding the buttons: a mouse press there leaves the field focused (WebKit) */
        footer: { 'data-form-footer': true, onMouseDown: (e: MouseEvent) => e.preventDefault() },
    };
}

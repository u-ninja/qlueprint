import { useId, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Options, showOption } from '@/components/ui/search-select';
import { matchTypes, type ColumnType } from '@/lib/column-types';

type Props = Omit<ComponentProps<typeof Input>, 'value' | 'onChange'> & {
    value: string;
    onValueChange: (type: string) => void;
    types: ColumnType[];
};

/** A column type to type in, with suggestions under it. Any text is allowed: databases have types of their own */
export function TypeInput({ value, onValueChange, types, onBlur, ...props }: Props) {
    const input = useRef<HTMLInputElement>(null);
    const listId = useId();
    const [open, setOpen] = useState(false);
    // Before anything is typed the whole list shows, on the type it has now
    const [typed, setTyped] = useState(false);
    const [active, setActive] = useState(-1);

    const matches = matchTypes(types, typed ? value : '');
    // Headings only fit the whole list: matches are in order of fit
    const shown = matches.map((t) => ({ value: t.name, label: t.name, hint: t.hint, group: typed ? undefined : t.group }));
    const showing = open && shown.length > 0;

    const show = () => {
        setOpen(true);
        setTyped(false);
        setActive(types.findIndex((t) => t.name === value));
    };
    const pick = (type: string) => {
        onValueChange(type);
        setOpen(false);
        // A length is there to be changed: varchar(255) leaves 255 selected
        const [from, to] = [type.indexOf('(') + 1, type.indexOf(')')];
        requestAnimationFrame(() => {
            input.current?.focus();
            input.current?.setSelectionRange(from > 0 ? from : type.length, from > 0 ? to : type.length);
        });
    };
    const move = (to: number) => {
        setActive(showOption(listId, to, shown.length));
    };
    const onKeyDown = (e: KeyboardEvent) => {
        if (!showing) {
            if (e.key !== 'ArrowDown') return;
            show();
        } else if (e.key === 'ArrowDown') move(active + 1);
        else if (e.key === 'ArrowUp') move(active - 1);
        else if (e.key === 'Enter' && shown[active] && shown[active].value !== value) pick(shown[active].value);
        else return;
        e.preventDefault();
    };

    return (
        <Popover open={showing} onOpenChange={setOpen}>
            <PopoverAnchor asChild>
                <Input
                    {...props}
                    ref={input}
                    role="combobox"
                    aria-expanded={showing}
                    aria-controls={showing ? listId : undefined}
                    aria-autocomplete="list"
                    aria-activedescendant={showing && shown[active] ? `${listId}-${active}` : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    value={value}
                    onClick={() => !showing && show()}
                    onFocus={(e) => e.target.select()}
                    onBlur={(e) => {
                        setOpen(false);
                        onBlur?.(e);
                    }}
                    onChange={(e) => {
                        onValueChange(e.target.value);
                        setOpen(true);
                        setTyped(true);
                        // Enter takes the best match, but never swaps a length the person wrote
                        setActive(e.target.value.trim() ? 0 : -1);
                    }}
                    onKeyDown={onKeyDown}
                />
            </PopoverAnchor>
            <PopoverContent
                className="max-h-64 w-(--radix-popover-trigger-width) min-w-64 overflow-y-auto p-1"
                onOpenAutoFocus={(e) => e.preventDefault()}
                onCloseAutoFocus={(e) => e.preventDefault()}
                onInteractOutside={(e) => e.target === input.current && e.preventDefault()}
                // Keeps the caret in the field while a type is clicked
                onMouseDown={(e) => e.preventDefault()}
                // The dialog behind stops scrolling outside itself; this list is outside it
                onWheel={(e) => e.stopPropagation()}
            >
                <div id={listId} role="listbox" aria-label="Types">
                    <Options shown={shown} value={value} active={active} listId={listId} onPick={(o) => pick(o.value)} onPoint={setActive} />
                </div>
            </PopoverContent>
        </Popover>
    );
}

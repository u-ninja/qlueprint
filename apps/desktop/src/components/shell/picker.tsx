import { useRef, type KeyboardEvent } from 'react';
import { iconButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MoreIcon } from '@/lib/icons';
import { cn } from '@/lib/utils';
import type { Leave } from './ContainerMenu';
import { openMenu } from './tree';

// What the top bar's connection and database pickers share

/** Lists longer than this get a filter box */
export const filterAt = 7;

export const pickerTrigger =
    'flex h-(--control) max-w-44 min-w-20 items-center gap-1.5 rounded-md px-2 text-fg2 transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70';
export const pickerRow = 'flex items-center rounded-md hover:bg-hover focus-within:bg-hover data-[state=open]:bg-hover';
export const pickerList = 'max-h-[min(22rem,60vh)] overflow-y-auto';
export const footButton = 'flex h-(--control) w-full items-center gap-2 rounded-md px-2 text-left text-fg2 hover:bg-hover focus-visible:bg-hover';

/** Closes the popover, puts focus back on its button, then runs: a dialog opened that way returns there */
export function usePickerLeave(setOpen: (open: boolean) => void) {
    const trigger = useRef<HTMLButtonElement>(null);
    const pending = useRef<(() => void) | null>(null);
    const leave: Leave = (run) => {
        pending.current = run;
        setOpen(false);
    };
    const onCloseAutoFocus = (e: Event) => {
        const run = pending.current;
        pending.current = null;
        if (!run) return;
        e.preventDefault();
        trigger.current?.focus();
        run();
    };
    return { trigger, leave, onCloseAutoFocus };
}

/** Down and up move between the rows, as in a menu */
function toFirstRow(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'ArrowDown') return;
    e.preventDefault();
    e.currentTarget.closest('[role=dialog]')?.querySelector<HTMLElement>('[data-row]')?.focus();
}

export function PickerFilter({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
    return (
        <Input
            type="search"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={toFirstRow}
            placeholder="Filter…"
            aria-label={label}
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            className="mb-1"
        />
    );
}

/** Opens the row's right-click menu */
export function MoreButton({ label, title }: { label: string; title: string }) {
    return (
        <button
            type="button"
            onClick={(e) => openMenu(e.currentTarget)}
            aria-haspopup="menu"
            aria-label={label}
            title={title}
            className={cn(iconButton, 'mr-1 hover:bg-transparent')}
        >
            <MoreIcon className="size-4" aria-hidden />
        </button>
    );
}

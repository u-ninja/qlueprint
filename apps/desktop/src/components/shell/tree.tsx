import { createContext, useContext, type KeyboardEvent, type ReactNode } from 'react';
import { ExpandIcon } from '@/lib/icons';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu';
import { cn } from '@/lib/utils';

// The rows, menus and filter shared by the explorer and the top bar's pickers

export const row = 'group flex h-(--control) items-center gap-1.5 rounded-md px-1 hover:bg-hover';
/** The one shown or chosen in the sidebar sits on the sheet colour */
export const chosen = 'bg-sheet font-semibold text-foreground hover:bg-sheet';

/** Shift+F10 or the menu key opens the focused row’s menu under it (WebKit doesn’t do this itself) */
export function menuKey(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
    e.preventDefault();
    const { left, bottom } = e.currentTarget.getBoundingClientRect();
    e.target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left + 24, clientY: bottom }));
}

/** Opens the menu of the row a "more" button is in, under the button */
export function openMenu(button: HTMLElement) {
    const { left, bottom } = button.getBoundingClientRect();
    button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: left, clientY: bottom }));
}

// What a menu item opens starts once its menu has closed: a dialog then returns focus to the row,
// and an inline rename can keep it (preventDefault). One menu is open at a time
let afterClose: ((e: Event) => void) | null = null;
export const later = (run: (e: Event) => void) => () => {
    afterClose = run;
};

/** Right-click (or the keyboard, see menuKey) on `children` opens `menu`'s items */
export function RowMenu({ menu, children }: { menu: ReactNode; children: ReactNode }) {
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild onKeyDown={menuKey}>
                {children}
            </ContextMenuTrigger>
            <ContextMenuContent
                onCloseAutoFocus={(e) => {
                    const run = afterClose;
                    afterClose = null;
                    run?.(e);
                }}
            >
                {menu}
            </ContextMenuContent>
        </ContextMenu>
    );
}

/** A schema or group row: opens and closes what's under it */
export function BranchRow(props: {
    lead?: ReactNode;
    label: string;
    open: boolean;
    onToggle: () => void;
    /** Shown open whatever its own state, while the filter has a match inside */
    disabled?: boolean;
    meta?: ReactNode;
    /** Context menu items for the row */
    menu?: ReactNode;
    className?: string;
}) {
    const { lead, label, open, onToggle, disabled, meta, menu, className } = props;
    const line = (
        <button
            aria-expanded={open}
            onClick={onToggle}
            disabled={disabled}
            className={cn(row, 'w-full text-left focus-visible:bg-hover data-[state=open]:bg-hover', className)}
        >
            <ExpandIcon className={cn('size-4 flex-none text-fg3 transition-transform duration-300', open && 'rotate-90')} aria-hidden />
            {lead}
            <span className="min-w-0 flex-1 truncate" title={label}>
                {label}
            </span>
            {meta && <span className="flex-none pr-1 text-xs font-medium text-fg3">{meta}</span>}
        </button>
    );
    return menu ? <RowMenu menu={menu}>{line}</RowMenu> : line;
}

/** The explorer's filter, lowercased; '' shows everything */
export const FilterContext = createContext('');

/** The part of a name the filter matched, marked so the eye lands on why it's listed */
export function Highlight({ text }: { text: string }) {
    const filter = useContext(FilterContext);
    const at = filter ? text.toLowerCase().indexOf(filter) : -1;
    if (at < 0) return text;
    return (
        <>
            {text.slice(0, at)}
            <mark className="rounded-sm bg-info-soft text-foreground">{text.slice(at, at + filter.length)}</mark>
            {text.slice(at + filter.length)}
        </>
    );
}

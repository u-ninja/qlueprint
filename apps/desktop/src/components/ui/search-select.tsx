import * as React from 'react';
import { CheckIcon, ChooseIcon, SearchIcon } from '@/lib/icons';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { selectTriggerClass } from '@/components/ui/select';
import { cn } from 'cn';
import { useRowControl } from '@/lib/row-control';

export type SearchSelectOption = {
    value: string;
    label: string;
    hint?: string;
    /** Options with the same group sit together under it as a heading; list them next to each other */
    group?: string;
    /** Draws the option's label in this CSS font */
    fontFamily?: string;
};

type Props = {
    value: string;
    onValueChange: (value: string) => void;
    options: SearchSelectOption[];
    /** Shown when nothing is picked, or when the picked value is not in `options` */
    placeholder?: string;
    /** Small heading above the list */
    heading?: string;
    /** A line under the list, for one still loading or that couldn't be read */
    status?: React.ReactNode;
    /** Called each time the list opens */
    onOpen?: () => void;
    id?: string;
    leading?: React.ReactNode;
    disabled?: boolean;
    title?: string;
    'aria-label'?: string;
    className?: string;
    contentClassName?: string;
};

type OptionRowProps = {
    option: SearchSelectOption;
    index: number;
    listId: string;
    picked: boolean;
    active: boolean;
    onPick: (option: SearchSelectOption) => void;
    onPoint: (index: number) => void;
};

/** Memoized: moving through hundreds of options redraws two rows, not all of them */
const OptionRow = React.memo(function OptionRow({ option: o, index, listId, picked, active, onPick, onPoint }: OptionRowProps) {
    return (
        <div
            id={`${listId}-${index}`}
            role="option"
            aria-selected={picked}
            title={o.label}
            onClick={() => onPick(o)}
            onMouseMove={() => onPoint(index)}
            className={cn(
                // Rows out of view aren't drawn, so hundreds of fonts don't all load to open the list
                'flex h-(--control) items-center gap-2 rounded-sm pr-2 pl-2.5 text-[14px] select-none [content-visibility:auto]',
                active && 'bg-muted',
                picked && 'font-medium',
            )}
        >
            <span className="min-w-0 flex-1 truncate" style={{ fontFamily: o.fontFamily }}>
                {o.label}
            </span>
            {o.hint && <span className="flex-none text-xs text-fg3">{o.hint}</span>}
            {picked && <CheckIcon className="size-4 flex-none text-primary-text" aria-hidden />}
        </div>
    );
});

type OptionsProps = Pick<OptionRowProps, 'listId' | 'onPick' | 'onPoint'> & { shown: SearchSelectOption[]; value: string; active: number };

/** The rows, under their group headings. Its own component so they're only built while the list is open */
export function Options({ shown, value, active, ...row }: OptionsProps) {
    // Runs of neighbours that share a group, each option keeping its place in the whole list
    const groups: { name?: string; rows: React.ReactNode[] }[] = [];
    shown.forEach((o, i) => {
        if (!groups.length || groups[groups.length - 1].name !== o.group) groups.push({ name: o.group, rows: [] });
        groups[groups.length - 1].rows.push(
            <OptionRow key={o.value} option={o} index={i} picked={o.value === value} active={i === active} {...row} />,
        );
    });
    return groups.map((g, n) =>
        g.name ? (
            <div key={g.name} role="group" aria-labelledby={`${row.listId}-group-${n}`}>
                <div role="presentation" id={`${row.listId}-group-${n}`} className="px-2.5 pt-2 pb-1 text-xs text-fg3">
                    {g.name}
                </div>
                {g.rows}
            </div>
        ) : (
            g.rows
        ),
    );
}

/** Scrolls to option `to` of a list, or the nearest there is, and says which it was */
export function showOption(listId: string, to: number, length: number) {
    const i = Math.min(Math.max(to, 0), length - 1);
    document.getElementById(`${listId}-${i}`)?.scrollIntoView({ block: 'nearest' });
    return i;
}

/** A Select with a filter box: for lists too long to scan (every database on a server) */
export function SearchSelect({
    value,
    onValueChange,
    options,
    placeholder,
    heading,
    status,
    onOpen,
    leading,
    disabled,
    className,
    contentClassName,
    ...own
}: Props) {
    const rest = useRowControl(own);
    const [open, setOpen] = React.useState(false);
    const [query, setQuery] = React.useState('');
    const [active, setActive] = React.useState(0);
    const listId = React.useId();

    const shown = React.useMemo(() => {
        const q = query.trim().toLowerCase();
        return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
    }, [options, query]);

    const selectedAt = () =>
        Math.max(
            0,
            options.findIndex((o) => o.value === value),
        );
    const onOpenChange = (next: boolean) => {
        if (next) onOpen?.();
        setOpen(next);
        setQuery('');
        setActive(selectedAt());
    };
    // Options that arrive while it's open move the picked one: follow it, unless a search is under way
    const [count, setCount] = React.useState(options.length);
    if (count !== options.length) {
        setCount(options.length);
        if (!query) setActive(selectedAt());
    }
    // Opens on the picked option, and stays on it as more arrive
    const showPicked = React.useCallback(
        (list: HTMLDivElement | null) => list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }),
        // A new callback per length is what runs it again
        [options.length],
    );
    const pick = (o: SearchSelectOption | undefined) => {
        if (!o) return;
        onValueChange(o.value);
        setOpen(false);
    };
    // The rows' own handle on the latest pick, so a new onValueChange each render doesn't redraw them all
    const latestPick = React.useRef(pick);
    React.useEffect(() => {
        latestPick.current = pick;
    });
    const onPick = React.useCallback((o: SearchSelectOption) => latestPick.current(o), []);
    const move = (to: number) => {
        setActive(showOption(listId, to, shown.length));
    };
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') move(active + 1);
        else if (e.key === 'ArrowUp') move(active - 1);
        else if (e.key === 'Enter') pick(shown[active]);
        else return;
        e.preventDefault();
    };

    const current = options.find((o) => o.value === value);

    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger disabled={disabled} data-slot="select-trigger" className={cn(selectTriggerClass, className)} {...rest}>
                {leading}
                <span className={cn('min-w-0 flex-1 truncate text-left', !current && 'text-muted-foreground')}>{current?.label ?? placeholder}</span>
                <ChooseIcon className="size-4 text-muted-foreground" />
            </PopoverTrigger>
            <PopoverContent align="end" className={cn('w-(--radix-popover-trigger-width) max-w-80 min-w-56 p-0', contentClassName)}>
                <div className="flex items-center gap-2 border-b border-border-soft px-2.5">
                    <SearchIcon className="size-4 flex-none text-muted-foreground" aria-hidden />
                    <input
                        autoFocus
                        role="combobox"
                        aria-expanded
                        aria-controls={listId}
                        aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
                        autoComplete="off"
                        spellCheck={false}
                        value={query}
                        onChange={(e) => {
                            setQuery(e.target.value);
                            setActive(0);
                        }}
                        onKeyDown={onKeyDown}
                        placeholder="Search…"
                        aria-label="Search"
                        className="h-(--control) w-full bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
                    />
                </div>
                <div ref={showPicked} id={listId} role="listbox" aria-label={heading} className="max-h-64 overflow-y-auto p-1">
                    <Options shown={shown} value={value} active={active} listId={listId} onPick={onPick} onPoint={setActive} />
                    {shown.length === 0 && <p className="px-2.5 py-6 text-center text-[14px] text-muted-foreground">No matches</p>}
                </div>
                {status && (
                    <p role="status" className="border-t border-border-soft px-2.5 py-1.5 text-xs text-fg3">
                        {status}
                    </p>
                )}
            </PopoverContent>
        </Popover>
    );
}

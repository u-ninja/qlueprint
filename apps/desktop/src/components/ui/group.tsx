import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from 'cn';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { RowControl } from '@/lib/row-control';

// Forms as grouped rows: a label left, its value right, related rows in one grey panel. The row ties the
// label, hint and error to the control inside (Input, SelectTrigger, SearchSelect, Switch), which needs no id.
// Outside a Group a row stacks its label over the control

// A hairline between rows, inset from the label's edge
const rowClass =
    'relative min-w-0 in-data-[slot=group]:min-h-9 in-data-[slot=group]:py-1 in-data-[slot=group]:pr-1 in-data-[slot=group]:pl-3 in-data-[slot=group]:not-first:before:absolute in-data-[slot=group]:not-first:before:inset-x-0 in-data-[slot=group]:not-first:before:top-0 in-data-[slot=group]:not-first:before:left-3 in-data-[slot=group]:not-first:before:h-px in-data-[slot=group]:not-first:before:bg-line in-data-[slot=group]:first:rounded-t-lg in-data-[slot=group]:last:rounded-b-lg has-data-inline-error:bg-danger-soft';
// What ends a row (switch, button, icon) lines up 12px from the panel's edge, as its text and arrows do
const endClass = '[&>[role=switch]]:mr-2 [&>[data-size=default]:last-of-type]:-mr-0.5 [&>[data-size=icon]:last-of-type]:mr-0.5';
// A field in a value cell takes the room there is
const cellClass = `flex min-w-0 items-center gap-1 [&>.field-box]:min-w-0 [&>.field-box]:grow [&>.field-box]:basis-0 ${endClass}`;
const noteClass = 'order-last basis-full text-xs leading-4 in-data-[slot=group]:px-2.5 in-data-[slot=group]:pb-1';

/** A panel of rows, with a small heading when a form has more than one */
function Group({ heading, className, children, ...props }: ComponentProps<'div'> & { heading?: ReactNode }) {
    const id = useId();
    return (
        <div role="group" aria-labelledby={heading ? id : undefined} className="min-w-0" {...props}>
            {heading && (
                <div id={id} className="px-3 pb-1 text-xs text-fg3">
                    {heading}
                </div>
            )}
            <div data-slot="group" className={cn('rounded-lg', className)}>
                {children}
            </div>
        </div>
    );
}

type RowProps = {
    label: ReactNode;
    /** The control's id, when something else needs it */
    id?: string;
    hint?: ReactNode;
    /** What is wrong and what to do. Shown under the value, and the row turns light red */
    error?: ReactNode;
    /** Label left and a switch or select at the right end; the hint goes under the label */
    wide?: boolean;
    className?: string;
    children: ReactNode;
};

function GroupRow({ label, id, hint, error, wide, className, children }: RowProps) {
    const own = useId();
    const controlId = id ?? own;
    const hintId = hint ? `${controlId}-hint` : undefined;
    const errorId = error ? `${controlId}-error` : undefined;
    return (
        <div
            data-slot="group-row"
            className={cn(
                rowClass,
                wide
                    ? 'flex flex-wrap items-center justify-between gap-x-3'
                    : 'flex flex-col gap-1.5 in-data-[slot=group]:grid in-data-[slot=group]:grid-cols-[108px_minmax(0,1fr)] in-data-[slot=group]:items-start in-data-[slot=group]:gap-x-2 in-data-[slot=group]:gap-y-0',
                error && 'bg-danger-soft',
                className,
            )}
        >
            <Label
                htmlFor={controlId}
                className={cn(
                    'block min-w-0 font-medium',
                    wide ? 'flex-1 leading-5' : 'in-data-[slot=group]:leading-7 in-data-[slot=group]:text-fg2',
                )}
            >
                {label}
                {wide && hint && (
                    <span id={hintId} className="block text-xs leading-4 font-normal text-fg3">
                        {hint}
                    </span>
                )}
            </Label>
            <div className={wide ? cn('flex flex-none items-center gap-1', endClass) : cn(cellClass, 'flex-wrap')}>
                <RowControl.Provider value={{ id: controlId, describedBy: errorId ?? hintId, invalid: error ? true : undefined }}>
                    {children}
                </RowControl.Provider>
                {!wide && hint && (
                    <p id={hintId} className={cn(noteClass, 'text-fg3')}>
                        {hint}
                    </p>
                )}
                {!wide && error && (
                    <p id={errorId} role="alert" className={cn(noteClass, 'text-danger')}>
                        {error}
                    </p>
                )}
            </div>
            {wide && error && (
                <p id={errorId} role="alert" className="basis-full text-xs leading-4 text-danger">
                    {error}
                </p>
            )}
        </div>
    );
}

/** A second, short control in a row, with its own small label: the port beside the host */
function GroupInline({ label, id, error, className, children }: Omit<RowProps, 'hint' | 'wide'>) {
    const own = useId();
    const controlId = id ?? own;
    const errorId = error ? `${controlId}-error` : undefined;
    return (
        <>
            <Label htmlFor={controlId} className="flex-none pl-1.5 text-fg2">
                {label}
            </Label>
            <div className={cn(cellClass, 'w-20 flex-none', className)}>
                <RowControl.Provider value={{ id: controlId, describedBy: errorId, invalid: error ? true : undefined }}>
                    {children}
                </RowControl.Provider>
            </div>
            {error && (
                <p id={errorId} data-inline-error role="alert" className={cn(noteClass, 'text-danger')}>
                    {error}
                </p>
            )}
        </>
    );
}

/** A row that is one checkbox: the whole row clicks it */
function GroupCheck({ children, trailing, ...props }: ComponentProps<typeof Checkbox> & { trailing?: ReactNode }) {
    return (
        <label data-slot="group-row" className={cn(rowClass, 'flex items-center gap-2.5')}>
            <Checkbox {...props} />
            <span className="min-w-0 flex-1 truncate">{children}</span>
            {trailing && <span className="flex-none pr-2 text-xs text-fg3">{trailing}</span>}
        </label>
    );
}

export { Group, GroupCheck, GroupInline, GroupRow };

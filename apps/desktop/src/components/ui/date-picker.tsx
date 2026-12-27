import { useRef, useState } from 'react';
import { iconButton } from '@/components/ui/button';
import { CalendarIcon, CloseIcon } from '@/lib/icons';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { fromDay, showDay, toDay } from '@/lib/days';

type Props = {
    /** Names the field: "From", "To" */
    label: string;
    /** YYYY-MM-DD, or '' for none */
    value: string;
    onChange: (day: string) => void;
};

/** A field showing one day in the user's locale, picked from the calendar and clearable */
export function DatePicker({ label, value, onChange }: Props) {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const day = fromDay(value);
    const text = showDay(value) || 'Any date';

    return (
        <div className="flex h-(--control) min-w-0 items-center rounded-md field-box pr-1">
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger
                    ref={trigger}
                    aria-label={`${label}: ${text}`}
                    className="flex h-full min-w-0 flex-1 items-center justify-between gap-1 rounded-md pl-2.5 pr-1 text-left text-sm outline-none"
                >
                    <span className={day ? 'truncate text-foreground' : 'truncate text-muted-foreground'}>{text}</span>
                    {!day && <CalendarIcon className="size-4 flex-none text-muted-foreground" aria-hidden />}
                </PopoverTrigger>
                <PopoverContent aria-label={`${label} date`} className="w-auto p-2">
                    <Calendar
                        mode="single"
                        autoFocus
                        selected={day}
                        defaultMonth={day}
                        onSelect={(d) => {
                            onChange(d ? toDay(d) : '');
                            setOpen(false);
                        }}
                    />
                </PopoverContent>
            </Popover>
            {day && (
                <button
                    type="button"
                    aria-label={`Clear ${label.toLowerCase()} date`}
                    title="Clear"
                    onClick={() => {
                        onChange('');
                        trigger.current?.focus();
                    }}
                    className={iconButton}
                >
                    <CloseIcon className="size-4" aria-hidden />
                </button>
            )}
        </div>
    );
}

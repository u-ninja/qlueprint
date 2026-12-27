import * as React from 'react';
import { cn } from 'cn';
import { CheckIcon } from '@/lib/icons';
import { Checkbox as CheckboxPrimitive } from 'radix-ui';

/** A 16px box. It's a button, so a <label> around it and its text makes the whole row clickable */
function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
    return (
        <CheckboxPrimitive.Root
            data-slot="checkbox"
            className={cn(
                'grid size-4 flex-none place-items-center rounded-[calc(var(--radius-sm)-1px)] inset-ring-1 inset-ring-edge-control transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/70 disabled:opacity-50 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=checked]:inset-ring-0',
                className,
            )}
            {...props}
        >
            <CheckboxPrimitive.Indicator>
                <CheckIcon className="size-4" aria-hidden />
            </CheckboxPrimitive.Indicator>
        </CheckboxPrimitive.Root>
    );
}

export { Checkbox };

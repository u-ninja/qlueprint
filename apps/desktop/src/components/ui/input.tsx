import * as React from 'react';
import { cn } from 'cn';
import { useRowControl } from '@/lib/row-control';

function Input({ className, type, ...rest }: React.ComponentProps<'input'>) {
    const props = useRowControl(rest);
    return (
        <input
            type={type}
            data-slot="input"
            className={cn(
                'h-(--control) w-full min-w-0 rounded-md field-box px-2.5 py-0.5 text-sm outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground',
                className,
            )}
            {...props}
        />
    );
}

export { Input };

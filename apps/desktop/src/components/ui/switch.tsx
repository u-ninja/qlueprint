import * as React from 'react';
import { Switch as SwitchPrimitive } from 'radix-ui';

import { useRowControl } from '@/lib/row-control';
import { cn } from '@/lib/utils';

// shadcn's Switch, with named transitions instead of transition-all
function Switch({ className, ...rest }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
    const props = useRowControl(rest);
    return (
        <SwitchPrimitive.Root
            data-slot="switch"
            className={cn(
                'group/switch peer inline-flex h-4.5 w-8 shrink-0 items-center rounded-full px-0.5 transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/70 disabled:opacity-50 data-[state=checked]:bg-primary data-[state=unchecked]:bg-fill-strong data-[state=unchecked]:inset-ring-1 data-[state=unchecked]:inset-ring-edge-control',
                className,
            )}
            {...props}
        >
            <SwitchPrimitive.Thumb
                data-slot="switch-thumb"
                className="pointer-events-none block size-3.5 rounded-full transition-[translate,width] duration-300 group-active/switch:w-4.5 data-[state=checked]:translate-x-3.5 data-[state=checked]:bg-primary-foreground data-[state=checked]:group-active/switch:translate-x-2.5 data-[state=unchecked]:translate-x-0 data-[state=unchecked]:bg-fg2"
            />
        </SwitchPrimitive.Root>
    );
}

export { Switch };

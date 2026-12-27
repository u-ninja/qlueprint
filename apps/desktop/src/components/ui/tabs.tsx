import * as React from 'react';
import { cn } from 'cn';
import { Tabs as TabsPrimitive } from 'radix-ui';
import { useTabIndicator } from '@/lib/spring';

function Tabs({ className, orientation = 'horizontal', ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
    return (
        <TabsPrimitive.Root
            data-slot="tabs"
            data-orientation={orientation}
            className={cn('group/tabs flex gap-2 data-horizontal:flex-col', className)}
            {...props}
        />
    );
}

/** One soft fill that slides to the active tab */
function ActiveFill() {
    const ref = React.useRef<HTMLSpanElement>(null);
    useTabIndicator(ref);
    return (
        <span
            ref={ref}
            aria-hidden
            className="pointer-events-none absolute top-[calc(50%-var(--control)/2)] left-0 h-(--control) rounded-md bg-fill opacity-0"
        />
    );
}

function TabsList({ className, children, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
    return (
        <TabsPrimitive.List
            data-slot="tabs-list"
            className={cn('relative inline-flex h-(--control) w-fit items-center justify-center gap-0.5', className)}
            {...props}
        >
            <ActiveFill />
            {children}
        </TabsPrimitive.List>
    );
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
    return (
        <TabsPrimitive.Trigger
            data-slot="tabs-trigger"
            className={cn(
                "relative inline-flex h-(--control) flex-auto shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-sm font-medium whitespace-nowrap text-fg2 transition-colors outline-none not-disabled:hover:text-foreground not-disabled:data-inactive:hover:bg-fill focus-visible:ring-3 focus-visible:ring-ring/70 focus-visible:ring-inset disabled:opacity-50 data-active:font-semibold data-active:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
                className,
            )}
            {...props}
        />
    );
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
    return (
        <TabsPrimitive.Content
            data-slot="tabs-content"
            className={cn('flex-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset', className)}
            {...props}
        />
    );
}

export { Tabs, TabsList, TabsTrigger, TabsContent };

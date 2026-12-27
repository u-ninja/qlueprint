import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { Slot } from 'radix-ui';

// One solid button per area; everything else is plain text or an icon, filled only when pointed at
const buttonVariants = cva(
    "group/button inline-flex shrink-0 items-center justify-center rounded-md text-sm font-medium whitespace-nowrap transition-[color,background-color,opacity] duration-100 select-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    {
        variants: {
            variant: {
                default: 'bg-primary font-semibold text-primary-foreground not-disabled:hover:bg-primary-hover',
                ghost: 'text-fg2 not-disabled:hover:bg-fill not-disabled:hover:text-foreground not-disabled:active:bg-fill-strong aria-expanded:bg-fill aria-expanded:text-foreground aria-pressed:bg-fill aria-pressed:text-foreground',
                destructive: 'text-destructive not-disabled:hover:bg-danger-soft not-disabled:active:bg-destructive/20',
                // Only the last click of something that can't be undone
                'destructive-solid': 'bg-danger-solid font-semibold text-white not-disabled:hover:bg-danger-solid/90',
                link: 'text-primary-text underline-offset-4 not-disabled:hover:underline',
            },
            size: {
                default: 'h-(--control) gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
                icon: 'size-(--control)',
            },
        },
        defaultVariants: {
            variant: 'default',
            size: 'default',
        },
    },
);

function Button({
    className,
    variant = 'default',
    size = 'default',
    asChild = false,
    ...props
}: React.ComponentProps<'button'> &
    VariantProps<typeof buttonVariants> & {
        asChild?: boolean;
    }) {
    const Comp = asChild ? Slot.Root : 'button';

    return (
        <Comp data-slot="button" data-variant={variant} data-size={size} className={cn(buttonVariants({ variant, size, className }))} {...props} />
    );
}

/** A 24px icon button inside a row or a field, where the 28px one doesn't fit */
const iconButton =
    'grid size-6 flex-none place-items-center rounded-sm text-fg3 transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40';

export { iconButton, Button, buttonVariants };

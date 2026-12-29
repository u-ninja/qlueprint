import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useCopy } from '@/lib/use-copy';
import { count } from '@/lib/utils';

/** One statement to show, and how to find what it writes in the grid */
export type SqlItem = { sql: string; show: () => void };

/**
 * A button (`trigger`) and the modal it opens: the statements Save will run, read-only. They hold the person's row
 * data, so they are shown here and nowhere else (not in Messages, not in a log). `build` runs only when it opens.
 * The dialog owns the trigger, so focus starts inside it and returns to the button on close.
 */
export function SqlPreview({ trigger, build }: { trigger: ReactNode; build: () => SqlItem[] }) {
    const [open, setOpen] = useState(false);
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>{trigger}</DialogTrigger>
            {open && <Body items={build()} close={() => setOpen(false)} />}
        </Dialog>
    );
}

function Body({ items, close }: { items: SqlItem[]; close: () => void }) {
    const [copied, copy] = useCopy();
    const one = items.length === 1 ? items[0] : null;
    return (
        <DialogContent className="sm:max-w-2xl">
            <DialogHeader>
                <DialogTitle>SQL · {count(items.length, 'statement')}</DialogTitle>
                <DialogDescription>
                    {one ? 'What Save will run for this row.' : 'What Save will run, in this order, in one transaction.'} Nothing has been written
                    yet.
                </DialogDescription>
            </DialogHeader>
            <ol className="flex max-h-[50vh] flex-col gap-2 overflow-auto overscroll-contain">
                {items.map((item, i) => (
                    <li key={i} className="rounded-md border border-border-soft bg-editor">
                        {!one && (
                            <div className="flex items-center justify-between px-3 pt-1.5 text-xs text-fg3">
                                <span>{i + 1}</span>
                                <Button
                                    variant="ghost"
                                    onClick={() => {
                                        close();
                                        item.show();
                                    }}
                                    aria-label={`Show statement ${i + 1} in the grid`}
                                >
                                    Show
                                </Button>
                            </div>
                        )}
                        <pre
                            tabIndex={0}
                            translate="no"
                            aria-label={one ? 'SQL' : `Statement ${i + 1}`}
                            className="overflow-auto px-3 py-2 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground outline-none select-text focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset"
                        >
                            {item.sql};
                        </pre>
                    </li>
                ))}
            </ol>
            <DialogFooter showCloseButton>
                <Button variant="ghost" aria-live="polite" onClick={() => copy(items.map((i) => `${i.sql};`).join('\n'))}>
                    {copied ? 'Copied' : 'Copy'}
                </Button>
                {one && (
                    <Button
                        variant="ghost"
                        onClick={() => {
                            close();
                            one.show();
                        }}
                    >
                        Show in grid
                    </Button>
                )}
            </DialogFooter>
        </DialogContent>
    );
}

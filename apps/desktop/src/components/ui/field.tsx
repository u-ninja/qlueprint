import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';

/** A form control under its label, with an optional hint below */
export function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
    return (
        <div className="flex flex-col gap-1.5">
            <Label htmlFor={id}>{label}</Label>
            {children}
            {hint && <p className="text-xs text-fg3">{hint}</p>}
        </div>
    );
}

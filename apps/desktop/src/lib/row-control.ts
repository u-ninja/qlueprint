import { createContext, useContext } from 'react';

/** What a group row (components/ui/group.tsx) gives the control in it, so label, hint and error are tied to it */
export const RowControl = createContext<{ id?: string; describedBy?: string; invalid?: boolean }>({});

type Tied = { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling' };

/** A control's props with the row's filled in where it has none of its own */
export function useRowControl<P extends Tied>(props: P): P {
    const row = useContext(RowControl);
    return {
        ...props,
        id: props.id ?? row.id,
        'aria-describedby': props['aria-describedby'] ?? row.describedBy,
        'aria-invalid': props['aria-invalid'] ?? row.invalid,
    };
}

import type { ComponentType, ReactNode, SVGProps } from 'react';

/** Any icon in the app: the ones drawn here or lucide's (see icons.ts) */
export type Icon = ComponentType<Pick<SVGProps<SVGSVGElement>, 'className' | 'aria-hidden' | 'aria-label'>>;

/** In its own colour (--icon-… in index.css). Like lucide's, hidden from screen readers unless it's given a name */
function draw(color: string, shape: ReactNode): Icon {
    return function QlueIcon(props) {
        const label = props['aria-label'];
        return (
            <svg
                viewBox="0 0 16 16"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                role={label ? 'img' : undefined}
                aria-hidden={label ? undefined : true}
                {...props}
                // Down a pixel, level with the middle of the lowercase letters beside it
                style={{ color: `var(--icon-${color})`, translate: '0 1px' }}
            >
                {shape}
            </svg>
        );
    };
}

// The sidebar's own set, drawn on a 16px grid: a soft body, a clear outline and one solid part that
// says what it is. The colour tells kinds apart at a glance; the shape says the same without it.
const soft = { fill: 'currentColor', fillOpacity: 0.2 };
const solid = { fill: 'currentColor', stroke: 'none' };

export const TableIcon = draw(
    'table',
    <>
        <rect {...soft} x="1.75" y="2.25" width="12.5" height="11.5" rx="2.5" />
        <path {...solid} d="M1.75 6.5V4.75a2.5 2.5 0 0 1 2.5-2.5h7.5a2.5 2.5 0 0 1 2.5 2.5V6.5z" />
        <path d="M6.25 6.5v7.25M1.75 10.1h12.5" strokeWidth="1.2" />
    </>,
);

export const ViewIcon = draw(
    'view',
    <>
        <path {...soft} d="M1.4 8S3.7 3.5 8 3.5 14.6 8 14.6 8 12.3 12.5 8 12.5 1.4 8 1.4 8Z" />
        <circle {...solid} cx="8" cy="8" r="2.25" />
    </>,
);

export const FunctionIcon = draw(
    'function',
    <>
        <rect {...soft} x="1.75" y="1.75" width="12.5" height="12.5" rx="3.25" />
        <path d="M10.6 4.9c-1.3-.55-2.25 0-2.5 1.35L7.35 10.2c-.25 1.3-1.2 1.85-2.35 1.3M5.9 7.5h4" strokeWidth="1.35" />
    </>,
);

export const ProcedureIcon = draw(
    'procedure',
    <>
        <rect {...soft} x="1.75" y="1.75" width="12.5" height="12.5" rx="3.25" />
        <path {...solid} d="M6.2 5.45c0-.6.65-.95 1.15-.63l3.5 2.35c.45.3.45.96 0 1.26l-3.5 2.35a.75.75 0 0 1-1.15-.63z" />
    </>,
);

export const HistoryIcon = draw(
    'history',
    <>
        <circle {...soft} cx="8" cy="8" r="6.25" />
        <path d="M8 4.6V8.2l2.35 1.4" />
    </>,
);

export const ServersIcon = draw(
    'servers',
    <>
        <rect {...soft} x="1.75" y="2" width="12.5" height="5.25" rx="1.85" />
        <rect {...soft} x="1.75" y="8.75" width="12.5" height="5.25" rx="1.85" />
        <circle {...solid} cx="4.7" cy="4.62" r="1.05" />
        <circle {...solid} cx="4.7" cy="11.37" r="1.05" />
        <path d="M9 4.62h2.4M9 11.37h2.4" strokeWidth="1.2" />
    </>,
);

export const AuditIcon = draw(
    'audit',
    <>
        <path {...soft} d="M8 1.5 13.25 3.5v4c0 3.3-2.2 5.7-5.25 7-3.05-1.3-5.25-3.7-5.25-7v-4z" />
        <path d="m5.6 7.9 1.7 1.7 3.2-3.4" />
    </>,
);

export const SettingsIcon = draw(
    'settings',
    <>
        <path d="M1.75 4.75h6.5M12.25 4.75h2M1.75 11.25h2M7.75 11.25h6.5" />
        <circle {...soft} cx="10.25" cy="4.75" r="2" />
        <circle {...soft} cx="5.75" cy="11.25" r="2" />
    </>,
);

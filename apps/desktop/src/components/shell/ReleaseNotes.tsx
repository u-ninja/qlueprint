import type { Change } from '@/lib/changelog';

function Group({ label, changes }: { label: string; changes: Change[] }) {
    if (!changes.length) return null;
    return (
        <section className="flex flex-col gap-1.5">
            <h4 className="text-xs font-medium text-fg3">{label}</h4>
            <ul className="flex flex-col gap-2.5">
                {changes.map((c) => (
                    <li key={c.title + c.detail} className="text-[14px] leading-[1.45] text-fg3">
                        {c.title && <span className="font-medium text-fg">{c.title}. </span>}
                        {c.detail}
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** One release's changes, split into what's new and what's fixed */
export function ReleaseNotes({ changes }: { changes: Change[] }) {
    return (
        <div className="flex flex-col gap-4">
            <Group label="New and improved" changes={changes.filter((c) => !c.fixed)} />
            <Group label="Fixed" changes={changes.filter((c) => c.fixed)} />
        </div>
    );
}

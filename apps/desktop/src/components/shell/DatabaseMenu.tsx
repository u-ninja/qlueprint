import { useState } from 'react';
import { CheckIcon, OpenIcon } from '@/lib/icons';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { Connection } from '@/stores/connections';
import { showDatabase, useShown } from '@/stores/shown';
import { supports } from '@/lib/database-ddl';
import { engineName, hasDatabases, schemasAreDatabases } from '@/lib/engines';
import { cn } from '@/lib/utils';
import { ContainerMenu, openDatabaseAction } from './ContainerMenu';
import { filterAt, footButton, MoreButton, pickerList, pickerRow, pickerTrigger, PickerFilter, usePickerLeave } from './picker';
import { RowMenu } from './tree';

/** Why a connection's database is only shown, not picked */
const fixedReason = (c: Connection) =>
    hasDatabases(c.kind) ? 'Turn on “Show all databases” for this connection to switch' : `${engineName[c.kind]} has one database`;

/** Between the connection and its database, read as one path */
const slash = (
    <span aria-hidden className="-mx-1.5 flex-none text-fg3 max-[1000px]:-mx-0.5">
        /
    </span>
);

/**
 * The top bar's database button. MySQL's databases are its schemas. SQLite, and a connection limited
 * to one database, only name it
 */
export function DatabaseMenu() {
    const { c, database, choices } = useShown();
    const [open, setOpen] = useState(false);
    const [filter, setFilter] = useState('');
    const { trigger, leave, onCloseAutoFocus } = usePickerLeave(setOpen);
    if (!c) return null;

    const mysql = schemasAreDatabases(c.kind);
    if (!mysql && !c.switchable)
        return (
            <>
                {slash}
                <span className="max-w-44 min-w-0 truncate px-2 text-fg3" title={fixedReason(c)}>
                    {database ?? c.database}
                </span>
            </>
        );

    const q = filter.trim().toLowerCase();
    const listed = choices.length > filterAt && q ? choices.filter((name) => name.toLowerCase().includes(q)) : choices;
    const label = database ?? 'No database';

    return (
        <Popover
            open={open}
            onOpenChange={(o) => {
                setOpen(o);
                setFilter('');
            }}
        >
            {slash}
            <PopoverTrigger asChild>
                <button ref={trigger} type="button" aria-label={`Database: ${label}`} title={label} className={pickerTrigger}>
                    <span className="truncate">{label}</span>
                    <OpenIcon className="size-4 flex-none text-fg4" aria-hidden />
                </button>
            </PopoverTrigger>
            <PopoverContent className="w-64 p-1" aria-label="Databases" onCloseAutoFocus={onCloseAutoFocus}>
                {choices.length > filterAt && <PickerFilter value={filter} onChange={setFilter} label="Filter databases" />}
                <ul className={pickerList} aria-label="Databases">
                    {listed.map((name) => (
                        <li key={name}>
                            <RowMenu menu={<ContainerMenu c={c} database={name} name={name} schema={mysql ? name : undefined} onLeave={leave} />}>
                                <div className={cn(pickerRow, 'h-(--control)')}>
                                    <button
                                        type="button"
                                        data-row
                                        aria-current={name === database || undefined}
                                        onClick={() => {
                                            showDatabase(c.savedId, name);
                                            leave(() => {});
                                        }}
                                        className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-md px-2 text-left"
                                    >
                                        <CheckIcon
                                            className={cn('size-4 flex-none text-primary-text', name !== database && 'invisible')}
                                            aria-hidden
                                        />
                                        <span className="truncate" title={name}>
                                            {name}
                                        </span>
                                    </button>
                                    <MoreButton label={`Actions for ${name}`} title="Database actions" />
                                </div>
                            </RowMenu>
                        </li>
                    ))}
                    {!listed.length && <li className="px-2 py-3 text-fg3">{choices.length ? 'No database matches' : 'No databases'}</li>}
                </ul>
                {supports(c.kind, 'createDatabase') && (
                    <div className="mt-1 border-t border-border-soft pt-1">
                        <button type="button" onClick={() => leave(() => openDatabaseAction(c, 'createDatabase'))} className={footButton}>
                            New database…
                        </button>
                    </div>
                )}
            </PopoverContent>
        </Popover>
    );
}

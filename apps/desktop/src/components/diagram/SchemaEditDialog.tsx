import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { TableDetails } from '@/bindings';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Group, GroupCheck, GroupRow } from '@/components/ui/group';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useFieldChecks } from '@/lib/use-field-checks';
import { useReturnFocus } from '@/lib/use-return-focus';
import { schemasOf } from '@/components/shell/Explorer';
import { columnTypes, isListed } from '@/lib/column-types';
import { foreignKeyName, indexName, keyType, type NewColumn } from '@/lib/schema-ddl';
import type { Target } from '@/lib/schema-graph';
import { detailsOf } from '@/lib/table-details';
import { TypeInput } from './TypeInput';
import { useConnections, type Connection } from '@/stores/connections';
import { useSchemaEdit, type Edit } from '@/stores/schema-edit';
import { useUi } from '@/stores/ui';

/** A table's details, or null when it isn't in the database (yet): a table staged to be created has none */
function useDetails(target: Target, table: string | null) {
    const [loaded, setLoaded] = useState<{ table: string; details: TableDetails | null } | null>(null);
    useEffect(() => {
        if (!table) return;
        let current = true;
        detailsOf({ ...target, table }).then(
            (details) => current && setLoaded({ table, details }),
            () => current && setLoaded({ table, details: null }),
        );
        return () => {
            current = false;
        };
    }, [target.connectionId, target.database, target.schema, table]);
    return loaded?.table === table ? loaded.details : null;
}

const blankColumn = (type: string): NewColumn => ({ name: '', type, nullable: true, default: '', primary: false });

/** The one edit dialog for the window: opened from the graph, the inspector or a table's grid */
export function SchemaEditDialog() {
    const dialog = useSchemaEdit((s) => s.dialog);
    const closeEdit = useSchemaEdit((s) => s.closeEdit);
    const connection = useConnections((s) => s.connections.find((c) => c.id === dialog?.target.connectionId));
    const returnFocus = useReturnFocus();
    return (
        <Dialog open={dialog !== null} onOpenChange={(open) => !open && closeEdit()}>
            <DialogContent className="flex max-h-[calc(100%-2rem)] flex-col sm:max-w-md" {...returnFocus}>
                {dialog && connection && (
                    <EditForm key={JSON.stringify(dialog)} target={dialog.target} edit={dialog.edit} reveal={dialog.reveal} c={connection} />
                )}
            </DialogContent>
        </Dialog>
    );
}

const titleOf = (edit: Edit) => {
    switch (edit.kind) {
        case 'createTable':
            return 'New table';
        case 'renameTable':
            return `Rename ${edit.table}`;
        case 'addColumn':
            return `Add a column to ${edit.table}`;
        case 'renameColumn':
            return `Rename ${edit.table}.${edit.column}`;
        case 'addIndex':
            return `Add an index to ${edit.table}`;
        case 'addRelation':
            return `Link ${edit.table} to another table`;
    }
};

function EditForm({ target, edit, reveal, c }: { target: Target; edit: Edit; reveal: boolean; c: Connection }) {
    const id = useId();
    const { stage, closeEdit } = useSchemaEdit.getState();
    const engine = c.kind;
    const tableNames = (schemasOf(c, target.database).find((s) => s.name === target.schema)?.tables ?? []).filter((t) => !t.view).map((t) => t.name);
    const table = edit.kind === 'createTable' ? null : edit.table;
    const details = useDetails(target, table);
    const columns = details?.columns.map((x) => x.name) ?? [];
    // Also the ones this table has that aren't in the usual list, such as the database's own enums
    const ownTypes = [...new Set(details?.columns.map((x) => x.typeName))].filter((t) => !isListed(columnTypes[engine], t));
    const types = [...columnTypes[engine], ...ownTypes.map((name) => ({ name, hint: '', group: 'Used in this table' }))];

    // What the name is now, when renaming: keeping it isn't a clash with itself
    const current = edit.kind === 'renameTable' ? edit.table : edit.kind === 'renameColumn' ? edit.column : '';
    const [name, setName] = useState(current);
    const [column, setColumn] = useState<NewColumn>(() => blankColumn(columnTypes[engine][0].name));
    const [keyName, setKeyName] = useState('id');
    const [indexColumns, setIndexColumns] = useState<string[]>(edit.kind === 'addIndex' && edit.column ? [edit.column] : []);
    const [unique, setUnique] = useState(false);
    const [fkColumn, setFkColumn] = useState(edit.kind === 'addRelation' ? (edit.column ?? '') : '');
    const [refTable, setRefTable] = useState('');
    const [refColumn, setRefColumn] = useState('');
    const refDetails = useDetails(target, refTable || null);

    // Once the target table is read, its primary key is the natural column to point at
    useEffect(() => {
        if (!refDetails) return;
        setRefColumn((refDetails.columns.find((x) => x.key === 'PK') ?? refDetails.columns[0])?.name ?? '');
    }, [refDetails]);

    const trimmed = name.trim();
    const taken = edit.kind === 'createTable' || edit.kind === 'renameTable' ? tableNames : columns;
    const clash = taken.some((n) => n.toLowerCase() === trimmed.toLowerCase() && n !== current);
    const needsName = ['createTable', 'renameTable', 'addColumn', 'renameColumn'].includes(edit.kind);
    const derivedIndex = table ? indexName(table, indexColumns, unique) : '';
    const checks = useFieldChecks<'name' | 'key' | 'type' | 'columns' | 'from' | 'table' | 'ref'>({
        name:
            needsName &&
            (!trimmed
                ? 'Enter a name.'
                : clash
                  ? 'That name is already used here. Choose another.'
                  : trimmed === current && 'That’s the current name. Type a different one.'),
        key: edit.kind === 'createTable' && !keyName.trim() && 'Enter a name for the key column, such as id.',
        type: edit.kind === 'addColumn' && !column.type.trim() && 'Enter a type, such as text.',
        columns: edit.kind === 'addIndex' && !indexColumns.length && 'Tick at least one column.',
        from: edit.kind === 'addRelation' && !fkColumn && 'Choose the column that holds the link.',
        table: edit.kind === 'addRelation' && !refTable && 'Choose the table it points at.',
        ref: edit.kind === 'addRelation' && !!refTable && !refColumn && 'Choose the column it points at.',
    });
    const form = useRef<HTMLFormElement>(null);

    function submit(e: FormEvent) {
        e.preventDefault();
        if (!checks.check(form.current)) return;
        switch (edit.kind) {
            case 'createTable': {
                const key: NewColumn = { name: keyName.trim(), type: keyType[engine], nullable: false, default: '', primary: true };
                stage(target, { op: 'createTable', table: trimmed, columns: [key] });
                break;
            }
            case 'renameTable':
                stage(target, { op: 'renameTable', table: edit.table, to: trimmed });
                break;
            case 'renameColumn':
                stage(target, { op: 'renameColumn', table: edit.table, column: edit.column, to: trimmed });
                break;
            case 'addColumn':
                stage(target, { op: 'addColumn', table: edit.table, column: { ...column, name: trimmed } });
                break;
            case 'addIndex':
                stage(target, { op: 'createIndex', table: edit.table, name: trimmed || derivedIndex, columns: indexColumns, unique });
                break;
            case 'addRelation':
                stage(target, {
                    op: 'addForeignKey',
                    table: edit.table,
                    column: fkColumn,
                    refTable,
                    refColumn,
                    name: trimmed || foreignKeyName(edit.table, fkColumn),
                });
                break;
        }
        if (reveal) useUi.getState().setChangesOpen(true);
        closeEdit();
    }

    return (
        <form ref={form} noValidate onSubmit={submit} className="contents">
            <DialogHeader>
                <DialogTitle>{titleOf(edit)}</DialogTitle>
                <DialogDescription>Nothing changes in the database until you review and apply it.</DialogDescription>
            </DialogHeader>
            <div className="-m-1 flex min-h-0 flex-col gap-3 overflow-y-auto p-1">
                {edit.kind === 'addIndex' && (
                    <>
                        <Group heading="Columns, in order" className="max-h-44 overflow-auto">
                            {columns.map((col, i) => {
                                const at = indexColumns.indexOf(col);
                                return (
                                    <GroupCheck
                                        key={col}
                                        data-check={i === 0 ? 'columns' : undefined}
                                        aria-describedby={checks.errorOf('columns') && `${id}-columns-error`}
                                        checked={at >= 0}
                                        onCheckedChange={(on) => setIndexColumns(on ? [...indexColumns, col] : indexColumns.filter((x) => x !== col))}
                                        trailing={at >= 0 ? at + 1 : undefined}
                                    >
                                        {col}
                                    </GroupCheck>
                                );
                            })}
                        </Group>
                        {checks.errorOf('columns') && (
                            <p id={`${id}-columns-error`} role="alert" className="-mt-2 px-3 text-xs text-danger">
                                {checks.errorOf('columns')}
                            </p>
                        )}
                    </>
                )}
                <Group>
                    {needsName && (
                        <GroupRow
                            id={`${id}-name`}
                            label={edit.kind === 'createTable' || edit.kind === 'renameTable' ? 'Table name' : 'Column name'}
                            // A clash shows as it's typed
                            error={checks.errorOf('name') ?? (clash && 'That name is already used here. Choose another.')}
                        >
                            <Input
                                {...checks.field('name')}
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                spellCheck={false}
                                autoComplete="off"
                            />
                        </GroupRow>
                    )}
                    {edit.kind === 'createTable' && (
                        <GroupRow
                            id={`${id}-key`}
                            label="Primary key column"
                            hint="Numbers itself. Add the other columns after the table is made."
                            error={checks.errorOf('key')}
                        >
                            <Input
                                {...checks.field('key')}
                                value={keyName}
                                onChange={(e) => setKeyName(e.target.value)}
                                spellCheck={false}
                                autoComplete="off"
                            />
                        </GroupRow>
                    )}
                    {edit.kind === 'addColumn' && (
                        <>
                            <GroupRow id={`${id}-type`} label="Type" error={checks.errorOf('type')}>
                                <TypeInput
                                    {...checks.field('type')}
                                    value={column.type}
                                    onValueChange={(type) => setColumn({ ...column, type })}
                                    types={types}
                                    className="font-mono"
                                />
                            </GroupRow>
                            <GroupRow id={`${id}-default`} label="Default" hint="A SQL expression, written as the database reads it: 0, 'new', now()">
                                <Input
                                    value={column.default}
                                    onChange={(e) => setColumn({ ...column, default: e.target.value })}
                                    placeholder="None"
                                    spellCheck={false}
                                    autoComplete="off"
                                    className="font-mono"
                                />
                            </GroupRow>
                            <GroupRow wide id={`${id}-null`} label="Allows NULL">
                                <Switch checked={column.nullable} onCheckedChange={(nullable) => setColumn({ ...column, nullable })} />
                            </GroupRow>
                        </>
                    )}
                    {edit.kind === 'addIndex' && (
                        <>
                            <GroupRow id={`${id}-name`} label="Index name">
                                <Input
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    placeholder={derivedIndex}
                                    spellCheck={false}
                                    autoComplete="off"
                                    className="font-mono"
                                />
                            </GroupRow>
                            <GroupRow wide id={`${id}-unique`} label="Unique">
                                <Switch checked={unique} onCheckedChange={setUnique} />
                            </GroupRow>
                        </>
                    )}
                    {edit.kind === 'addRelation' && (
                        <>
                            <GroupRow id={`${id}-from`} label={`Column in ${edit.table}`} error={checks.errorOf('from')}>
                                <Select value={fkColumn} onValueChange={setFkColumn}>
                                    <SelectTrigger data-check="from">
                                        <SelectValue placeholder="Choose a column" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {columns.map((col) => (
                                            <SelectItem key={col} value={col}>
                                                {col}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </GroupRow>
                            <GroupRow id={`${id}-table`} label="Points at table" error={checks.errorOf('table')}>
                                <Select
                                    value={refTable}
                                    onValueChange={(t) => {
                                        setRefTable(t);
                                        setRefColumn('');
                                    }}
                                >
                                    <SelectTrigger data-check="table">
                                        <SelectValue placeholder="Choose a table" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {tableNames.map((t) => (
                                            <SelectItem key={t} value={t}>
                                                {t}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </GroupRow>
                            <GroupRow id={`${id}-ref`} label="and its column" error={checks.errorOf('ref')}>
                                <Select value={refColumn} onValueChange={setRefColumn} disabled={!refDetails}>
                                    <SelectTrigger data-check="ref">
                                        <SelectValue placeholder="Choose a column" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {refDetails?.columns.map((x) => (
                                            <SelectItem key={x.name} value={x.name}>
                                                {x.name} · {x.typeName}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </GroupRow>
                        </>
                    )}
                </Group>
            </div>
            <DialogFooter className="flex-none" {...checks.footer}>
                <Button type="button" variant="ghost" onClick={closeEdit}>
                    Cancel
                </Button>
                <Button type="submit">Stage change</Button>
            </DialogFooter>
        </form>
    );
}

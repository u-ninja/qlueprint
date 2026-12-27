import { useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Group, GroupRow } from '@/components/ui/group';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/loading';
import { Switch } from '@/components/ui/switch';
import { databaseSql, onDatabase, sameDatabase, type DatabaseAction } from '@/lib/database-ddl';
import { useFieldChecks } from '@/lib/use-field-checks';
import { useReturnFocus } from '@/lib/use-return-focus';
import { count } from '@/lib/utils';
import { errorMessage, useConnections } from '@/stores/connections';
import { lostEdits, useDatabaseActions, type DatabaseRequest } from '@/stores/database-actions';

/** The one database and schema dialog for the window, opened from the explorer's menus */
export function DatabaseDialog() {
    const request = useDatabaseActions((s) => s.request);
    const running = useDatabaseActions((s) => s.running);
    const close = useDatabaseActions((s) => s.close);
    const returnFocus = useReturnFocus();
    return (
        <Dialog open={request !== null} onOpenChange={(open) => !open && !running && close()}>
            <DialogContent className="flex max-h-[calc(100%-2rem)] flex-col sm:max-w-md" showCloseButton={!running} {...returnFocus}>
                {request && <ActionForm key={request.seq} request={request} />}
            </DialogContent>
        </Dialog>
    );
}

const verbs = { create: 'Create', rename: 'Rename', drop: 'Drop' } as const;

function ActionForm({ request }: { request: DatabaseRequest }) {
    const { kind, op, name: target, connectionId } = request;
    const id = useId();
    const { run, close } = useDatabaseActions.getState();
    const running = useDatabaseActions((s) => s.running);
    const verb = op.startsWith('create') ? 'create' : op.startsWith('rename') ? 'rename' : 'drop';
    const noun = onDatabase(op) ? 'database' : 'schema';
    const [name, setName] = useState(verb === 'rename' ? target : '');
    const [options, setOptions] = useState({ owner: '', encoding: '', charset: '', collation: '' });
    const [cascade, setCascade] = useState(false);
    const [typed, setTyped] = useState('');
    const [error, setError] = useState('');
    /** The created database the connection doesn't list */
    const [hidden, setHidden] = useState('');
    // Counted once, when the dialog opens: running the action discards them
    const [lost] = useState(() => lostEdits(request));

    const action: DatabaseAction =
        op === 'createDatabase'
            ? { op, name, ...options }
            : op === 'createSchema'
              ? { op, name }
              : op === 'dropDatabase'
                ? { op, name: target }
                : op === 'dropSchema'
                  ? { op, name: target, cascade }
                  : { op, name: target, to: name };

    let sql = '';
    let invalid = '';
    if (verb === 'drop' || name.trim()) {
        try {
            sql = databaseSql(kind, action);
        } catch (e) {
            invalid = errorMessage(e);
        }
    }
    // Losing a database, or a schema with everything in it, takes typing its name
    const confirm = op === 'dropDatabase' || (op === 'dropSchema' && cascade);
    const checks = useFieldChecks<'name' | 'typed'>({
        name:
            verb !== 'drop' &&
            (!name.trim()
                ? `Enter a name for the ${noun}.`
                : verb === 'rename' && name === target
                  ? 'That’s the current name. Type a different one.'
                  : invalid),
        typed: confirm && typed !== target && `Type “${target}” exactly, to confirm.`,
    });
    const form = useRef<HTMLFormElement>(null);
    // A drop waits for its confirmation; the others check their fields when pressed
    const blocked = verb === 'drop' && (!sql || (confirm && typed !== target));

    async function submit(e: FormEvent) {
        e.preventDefault();
        if (!checks.check(form.current) || !sql) return;
        setError('');
        try {
            if (!(await run(action))) return;
        } catch (err) {
            setError(errorMessage(err));
            return;
        }
        const fresh = useConnections.getState().connections.find((c) => c.id === connectionId);
        if (op === 'createDatabase' && fresh && !fresh.databases.some((d) => sameDatabase(kind, d, name))) setHidden(name);
        else close();
    }

    if (hidden) return <Hidden connectionId={connectionId} name={hidden} />;

    const field = (label: string, value: string, onChange: (value: string) => void, key?: 'name' | 'typed', placeholder?: string) => (
        <GroupRow id={`${id}-${label}`} label={label} error={key && checks.errorOf(key)}>
            <Input
                {...(key && checks.field(key))}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
                disabled={running}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
            />
        </GroupRow>
    );
    const option = (label: string, key: keyof typeof options) =>
        field(label, options[key], (value) => setOptions((o) => ({ ...o, [key]: value })), undefined, 'Server default');
    return (
        // A changed form is a new attempt: the last one's error no longer applies
        <form ref={form} noValidate onSubmit={submit} onChange={() => setError('')} className="contents">
            <DialogHeader>
                <DialogTitle className="pr-6 wrap-anywhere">{verb === 'create' ? `New ${noun}` : `${verbs[verb]} ${noun} “${target}”`}</DialogTitle>
                <DialogDescription>
                    {verb === 'create' && 'Runs on the server as soon as you create it.'}
                    {verb === 'rename' &&
                        (noun === 'database'
                            ? 'Tabs showing its tables close, and its query tabs ask for a connection before they run again.'
                            : 'Tabs showing its tables close.')}
                    {verb === 'drop' &&
                        (confirm ? 'Everything in it is deleted and can’t be brought back.' : 'Only an empty schema can be dropped this way.')}
                </DialogDescription>
            </DialogHeader>
            <div className="-m-1 flex min-h-0 flex-col gap-3 overflow-y-auto p-1">
                {(verb !== 'drop' || confirm || (op === 'dropSchema' && kind === 'postgres')) && (
                    <Group>
                        {verb !== 'drop' && field(verb === 'rename' ? 'New name' : 'Name', name, setName, 'name')}
                        {op === 'createDatabase' && kind === 'postgres' && (
                            <>
                                {option('Owner', 'owner')}
                                {option('Encoding', 'encoding')}
                            </>
                        )}
                        {op === 'createDatabase' && kind === 'mysql' && option('Character set', 'charset')}
                        {op === 'createDatabase' && kind !== 'postgres' && option('Collation', 'collation')}
                        {op === 'dropSchema' && kind === 'postgres' && (
                            <GroupRow wide id={`${id}-cascade`} label="Also drop everything in it">
                                <Switch
                                    checked={cascade}
                                    disabled={running}
                                    onCheckedChange={(on) => {
                                        setCascade(on);
                                        setError('');
                                    }}
                                />
                            </GroupRow>
                        )}
                        {confirm && field(`Type “${target}” to confirm`, typed, setTyped, 'typed')}
                    </Group>
                )}
                {lost > 0 && <p className="px-3 text-info">{count(lost, 'unsaved change')} will be lost.</p>}
                {sql && (
                    <pre className="panel-fill max-h-32 flex-none overflow-auto px-3 py-2 font-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap select-text">
                        {sql}
                    </pre>
                )}
                {error && (
                    <p role="alert" className="px-3 wrap-anywhere text-danger">
                        {error}
                    </p>
                )}
            </div>
            <DialogFooter className="flex-none" {...checks.footer}>
                <Button type="button" variant="ghost" onClick={close} disabled={running}>
                    Cancel
                </Button>
                <Button type="submit" variant={verb === 'drop' ? 'destructive-solid' : 'default'} disabled={blocked || running}>
                    {running && <Spinner />}
                    {verbs[verb]} {noun}
                </Button>
            </DialogFooter>
        </form>
    );
}

/** The database was created, but the connection is limited to one */
function Hidden({ connectionId, name }: { connectionId: string; name: string }) {
    const { close } = useDatabaseActions.getState();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');

    async function showAll() {
        setPending(true);
        setError('');
        try {
            await useConnections.getState().showAllDatabases(connectionId);
            close();
        } catch (e) {
            setError(errorMessage(e));
            setPending(false);
        }
    }

    return (
        <>
            <DialogHeader>
                <DialogTitle className="pr-6 wrap-anywhere">Created “{name}”</DialogTitle>
                <DialogDescription>This connection shows only one database, so the new one is hidden in the explorer.</DialogDescription>
            </DialogHeader>
            {error && (
                <p role="alert" className="wrap-anywhere text-danger">
                    {error}
                </p>
            )}
            <DialogFooter>
                <Button type="button" variant="ghost" onClick={close}>
                    Close
                </Button>
                <Button type="button" onClick={() => void showAll()} disabled={pending}>
                    {pending && <Spinner />}
                    Show all databases
                </Button>
            </DialogFooter>
        </>
    );
}

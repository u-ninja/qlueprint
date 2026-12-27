import { useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/loading';
import { Switch } from '@/components/ui/switch';
import { databaseSql, onDatabase, sameDatabase, type DatabaseAction } from '@/lib/database-ddl';
import { count } from '@/lib/utils';
import { errorMessage, useConnections } from '@/stores/connections';
import { lostEdits, useDatabaseActions, type DatabaseRequest } from '@/stores/database-actions';

/** The one database and schema dialog for the window, opened from the explorer's menus */
export function DatabaseDialog() {
    const request = useDatabaseActions((s) => s.request);
    const running = useDatabaseActions((s) => s.running);
    const close = useDatabaseActions((s) => s.close);
    // Focus goes back to the row the menu was opened on: there is no trigger for Radix to return it to
    const opener = useRef<HTMLElement | null>(null);
    return (
        <Dialog open={request !== null} onOpenChange={(open) => !open && !running && close()}>
            <DialogContent
                className="sm:max-w-md"
                showCloseButton={!running}
                onOpenAutoFocus={() => (opener.current = document.activeElement as HTMLElement | null)}
                onCloseAutoFocus={(e) => {
                    e.preventDefault();
                    opener.current?.focus();
                }}
            >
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
    const ready = !!sql && !(verb === 'rename' && name === target) && !(confirm && typed !== target);

    async function submit(e: FormEvent) {
        e.preventDefault();
        if (!ready) return;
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

    const field = (label: string, value: string, onChange: (value: string) => void, placeholder?: string) => (
        <Field id={`${id}-${label}`} label={label}>
            <Input
                id={`${id}-${label}`}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
                disabled={running}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
            />
        </Field>
    );
    const option = (label: string, key: keyof typeof options) =>
        field(label, options[key], (value) => setOptions((o) => ({ ...o, [key]: value })), 'Server default');

    return (
        // A changed form is a new attempt: the last one's error no longer applies
        <form onSubmit={submit} onChange={() => setError('')} className="contents">
            <DialogHeader>
                <DialogTitle className="pr-6 wrap-anywhere">{verb === 'create' ? `New ${noun}` : `${verbs[verb]} ${noun} “${target}”`}</DialogTitle>
                <DialogDescription>
                    {verb === 'create' && 'Runs on the server as soon as you create it.'}
                    {verb === 'rename' &&
                        (noun === 'database'
                            ? 'Tabs showing its tables close, and its query tabs move to the connection’s own database.'
                            : 'Tabs showing its tables close.')}
                    {verb === 'drop' &&
                        (confirm ? 'Everything in it is deleted and can’t be brought back.' : 'Only an empty schema can be dropped this way.')}
                </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3">
                {verb !== 'drop' && field(verb === 'rename' ? 'New name' : 'Name', name, setName)}
                {op === 'createDatabase' && kind === 'postgres' && (
                    <>
                        {option('Owner (optional)', 'owner')}
                        {option('Encoding (optional)', 'encoding')}
                    </>
                )}
                {op === 'createDatabase' && kind === 'mysql' && option('Character set (optional)', 'charset')}
                {op === 'createDatabase' && kind !== 'postgres' && option('Collation (optional)', 'collation')}
                {op === 'dropSchema' && kind === 'postgres' && (
                    <div className="flex items-center justify-between gap-3">
                        <Label htmlFor={`${id}-cascade`}>Also drop everything in it</Label>
                        <Switch
                            id={`${id}-cascade`}
                            checked={cascade}
                            disabled={running}
                            onCheckedChange={(on) => {
                                setCascade(on);
                                setError('');
                            }}
                        />
                    </div>
                )}
                {confirm && field(`Type “${target}” to confirm`, typed, setTyped)}
                {lost > 0 && <p className="text-warning">{count(lost, 'unsaved change')} will be lost.</p>}
                {sql && (
                    <pre className="max-h-32 overflow-auto rounded-md border border-border-soft bg-editor px-3 py-2 font-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap select-text">
                        {sql}
                    </pre>
                )}
                {(invalid || error) && (
                    <p role="alert" className="wrap-anywhere text-danger">
                        {invalid || error}
                    </p>
                )}
            </div>
            <DialogFooter>
                <Button type="button" variant="ghost" onClick={close} disabled={running}>
                    Cancel
                </Button>
                <Button type="submit" variant={verb === 'drop' ? 'destructive' : 'default'} disabled={!ready || running}>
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

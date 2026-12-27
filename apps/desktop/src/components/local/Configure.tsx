import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { CopyIcon, RefreshIcon } from '@/lib/icons';
import { commands, type LocalPlan, type Os, type Template } from '@/bindings';
import { Button } from '@/components/ui/button';
import { Group, GroupRow } from '@/components/ui/group';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { errorMessage } from '@/stores/connections';
import { useFieldChecks } from '@/lib/use-field-checks';
import { cn } from '@/lib/utils';
import { toRequest, type Draft } from './CreateLocalDialog';
import { generatePassword } from './stages';
import { StepFrame, mono } from './StepFrame';

function TextField({
    id,
    label,
    hint,
    error,
    ...props
}: { id: string; label: string; hint?: ReactNode; error?: string } & ComponentProps<typeof Input>) {
    return (
        <GroupRow id={id} label={label} hint={hint} error={error}>
            <Input id={id} spellCheck={false} autoComplete="off" {...props} />
        </GroupRow>
    );
}

/** A generated password, shown so it can be copied, and replaceable by typing or generating a new one */
function PasswordField({
    id,
    label,
    value,
    hint,
    onChange,
}: {
    id: string;
    label: string;
    value: string;
    hint: string;
    onChange: (value: string) => void;
}) {
    const [copied, setCopied] = useState(false);
    return (
        <GroupRow id={id} label={label} hint={hint}>
            <Input
                value={value}
                onChange={(e) => {
                    setCopied(false);
                    onChange(e.target.value);
                }}
                spellCheck={false}
                autoComplete="new-password"
                className={mono}
            />
            <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={copied ? 'Copied' : `Copy ${label.toLowerCase()}`}
                title={copied ? 'Copied' : 'Copy'}
                onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}
            >
                <CopyIcon aria-hidden />
            </Button>
            <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Generate a new ${label.toLowerCase()}`}
                title="Generate a new one"
                onClick={() => {
                    setCopied(false);
                    onChange(generatePassword());
                }}
            >
                <RefreshIcon aria-hidden />
            </Button>
        </GroupRow>
    );
}

export function Configure(props: {
    template: Template;
    draft: Draft;
    os: Os | null;
    onChange: (patch: Partial<Draft>) => void;
    onBack: () => void;
    onPlanned: (plan: LocalPlan) => void;
}) {
    const { template, draft, os, onChange, onBack, onPlanned } = props;
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState('');
    const [plan, setPlan] = useState<LocalPlan | null>(null);
    const server = draft.engine !== 'sqlite';
    const native = draft.provider === 'native';
    // The Windows installers (EDB, MariaDB MSI) take the admin password; Homebrew and Linux use socket auth
    // A MySQL/MariaDB root user signs in with the Password field, which also becomes the installer's admin password
    const rootUser = template.hasRootPassword && draft.user.toLowerCase() === 'root';
    const rootPassword = !rootUser && (template.hasRootPassword ? !native || os === 'windows' : native && os === 'windows');

    const checks = useFieldChecks<'database' | 'user' | 'port'>({
        database: !draft.database.trim() && (server ? 'Enter a name for the database.' : 'Enter a name for the file.'),
        user: server && !draft.user.trim() && 'Enter the user name to create.',
        port: server && !(draft.port >= 1024 && draft.port <= 65535) && 'Choose a port from 1024 to 65535.',
    });
    const form = useRef<HTMLFormElement>(null);

    async function next() {
        if (!checks.check(form.current)) return;
        setChecking(true);
        setError('');
        try {
            const checked = await commands.planLocalDatabase(toRequest(draft));
            if (checked.blockers.length) setPlan(checked);
            else onPlanned(checked);
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setChecking(false);
        }
    }

    const change = (patch: Partial<Draft>) => {
        setPlan(null);
        onChange(patch);
    };

    return (
        <StepFrame
            title={`Configure ${template.name}`}
            description={
                server
                    ? `${native ? 'Native install' : 'Docker container'} on 127.0.0.1. Defaults are filled in; change what you need.`
                    : 'A database file in QluePrint’s app data folder. The review shows the full path.'
            }
            footerProps={checks.footer}
            footer={
                <>
                    <Button variant="ghost" onClick={onBack}>
                        Back
                    </Button>
                    <Button className="ml-auto" onClick={() => void next()} disabled={checking}>
                        {checking ? 'Checking…' : 'Review'}
                    </Button>
                </>
            }
        >
            <form
                ref={form}
                noValidate
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                    e.preventDefault();
                    void next();
                }}
            >
                {server && (
                    <Group heading="Server">
                        <GroupRow label="Version" id="local-version">
                            <div role="radiogroup" aria-label="Version" className="flex flex-wrap gap-0.5">
                                {template.versions.map((v) => (
                                    <button
                                        key={v.id}
                                        type="button"
                                        role="radio"
                                        aria-checked={draft.version === v.id}
                                        onClick={() => change({ version: v.id })}
                                        className={cn(
                                            'h-(--control) rounded-md px-3 text-fg2 transition-colors outline-none hover:bg-fill hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/70',
                                            draft.version === v.id && 'bg-fill-strong font-semibold text-foreground',
                                        )}
                                    >
                                        {native ? v.id : v.tag}
                                    </button>
                                ))}
                            </div>
                        </GroupRow>
                        <TextField
                            id="local-port"
                            label="Port"
                            type="number"
                            min={1024}
                            max={65535}
                            {...checks.field('port')}
                            error={checks.errorOf('port')}
                            value={draft.port}
                            onChange={(e) => change({ port: Number(e.target.value) })}
                            className={mono}
                            hint={native && os !== 'windows' ? 'Native installs use the default port.' : undefined}
                        />
                        {!native && (
                            <TextField
                                id="local-container"
                                label="Container name"
                                value={draft.containerName}
                                placeholder={`qlueprint-${draft.engine}-${draft.port}`}
                                onChange={(e) => change({ containerName: e.target.value })}
                                className={mono}
                            />
                        )}
                    </Group>
                )}
                <Group heading={server ? 'Sign in' : undefined}>
                    <TextField
                        id="local-database"
                        label={server ? 'Database name' : 'File name'}
                        {...checks.field('database')}
                        error={checks.errorOf('database')}
                        value={draft.database}
                        onChange={(e) => change({ database: e.target.value })}
                        hint={server ? undefined : `Saved as ${draft.database || '…'}.db`}
                        required
                    />
                    {server && (
                        <TextField
                            id="local-user"
                            label="User"
                            {...checks.field('user')}
                            error={checks.errorOf('user')}
                            value={draft.user}
                            onChange={(e) => change({ user: e.target.value })}
                            required
                        />
                    )}
                    {server && (
                        <PasswordField
                            id="local-password"
                            label="Password"
                            value={draft.password}
                            onChange={(password) => change({ password })}
                            hint="Generated for you, or clear it for a login without a password. It goes into your system’s credential store, never into a file."
                        />
                    )}
                    {server && rootPassword && (
                        <PasswordField
                            id="local-root-password"
                            label={native ? 'Admin password' : 'Root password'}
                            value={draft.rootPassword}
                            onChange={(rootPassword) => change({ rootPassword })}
                            hint={
                                native
                                    ? 'For the server’s admin account. Copy it now: QluePrint doesn’t show it again.'
                                    : 'For the root account, or clear it to leave root without a password. Copy it now: QluePrint doesn’t show it again.'
                            }
                        />
                    )}
                </Group>
                <Group>
                    <GroupRow wide id="local-sample" label="Sample data" hint="Customers, products, orders and employees, plus example queries">
                        <Switch checked={draft.sampleData} onCheckedChange={(sampleData) => change({ sampleData })} />
                    </GroupRow>
                </Group>
                {/* Enter submits from any field */}
                <button type="submit" hidden />
            </form>

            {(error || plan) && (
                <div role="alert" className="mt-3 flex flex-col gap-2 rounded-lg bg-danger-soft p-3">
                    {error && <p className="text-danger">{error}</p>}
                    {plan?.blockers.map((b) => (
                        <p key={b} className="text-danger">
                            {b}
                        </p>
                    ))}
                    {plan?.suggestedPort != null && (
                        <Button variant="ghost" className="w-fit" onClick={() => change({ port: plan.suggestedPort! })}>
                            Use port {plan.suggestedPort}
                        </Button>
                    )}
                    {plan?.native && !plan.native.supported && plan.native.commands.length > 0 && (
                        <>
                            <p className="text-fg2">To set it up yourself:</p>
                            <pre className={cn(mono, 'rounded-md bg-sheet px-3 py-2 whitespace-pre-wrap select-text')}>
                                {plan.native.commands.join('\n')}
                            </pre>
                        </>
                    )}
                </div>
            )}
        </StepFrame>
    );
}

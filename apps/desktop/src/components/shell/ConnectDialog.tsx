import { useEffect, useRef, useState, type ClipboardEvent, type ComponentProps, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ExpandIcon, HideIcon, PreviousIcon, ShowIcon } from '@/lib/icons';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/loading';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Group, GroupInline, GroupRow } from '@/components/ui/group';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Facts } from '@/components/local/StepFrame';
import {
    commands,
    type ConnectRequest,
    type Engine,
    type MssqlAuth,
    type SavedConnection,
    type SshAuth,
    type SshTunnel,
    type SslMode,
} from '@/bindings';
import { errorMessage, useConnections } from '@/stores/connections';
import { connecting } from '@/stores/ssh-trust';
import { useLocal } from '@/stores/local';
import { connectEngine, connectEngines, engineName, type ConnectEngine } from '@/lib/engines';
import {
    parseConnectionString,
    serverName,
    sslModeNames,
    toConnectionString,
    type MssqlAuthKind,
    type Parsed,
    type SslMode as StringSslMode,
    type StringEngine,
} from '@/lib/connection-string';
import { useFieldChecks } from '@/lib/use-field-checks';
import { cn } from 'cn';
import { Enter, motion } from '@/lib/spring';
import { EngineLogo } from './engine-logos';

/** The form's values, as typed; `port` stays text until the request is built */
type Values = {
    host: string;
    port: string;
    user: string;
    password: string;
    database: string;
    path: string;
    showAll: boolean;
    /** Postgres and MySQL */
    sslMode: SslMode;
    sslCa: string;
    /** SQL Server. `user` is the SQL login, the Entra account, or the account that signed in */
    instance: string;
    auth: MssqlAuth;
    /** null: follow the host (on for Azure SQL) until it's set */
    encrypt: boolean | null;
    trustServerCertificate: boolean;
    tenantId: string;
    /** The app's client ID, or a user-assigned managed identity's */
    clientId: string;
    /** Reach the server through an SSH server; `sshPort` stays text like `port` */
    ssh: boolean;
    sshHost: string;
    sshPort: string;
    sshUser: string;
    sshAuth: SshAuth;
    sshKeyFile: string;
    /** The SSH password or the key's passphrase */
    sshSecret: string;
};

const AZURE_SQL = /\.(database\.windows\.net|database\.chinacloudapi\.cn|database\.usgovcloudapi\.net|fabric\.microsoft\.com)$/i;
const encrypts = (v: Values) => v.encrypt ?? AZURE_SQL.test(v.host.trim());

type AuthMethod = { id: MssqlAuth; label: string; hint?: string; user?: string; password?: boolean; warn?: boolean };

const authMethods: AuthMethod[] = [
    { id: 'sql_login', label: 'SQL Server login', user: 'User', password: true },
    { id: 'entra_interactive', label: 'Microsoft Entra MFA', hint: 'Signs in through your browser, with MFA when your organization asks for it.' },
    { id: 'azure_cli', label: 'Azure CLI', hint: 'Signs in as the account you used with “az login”.' },
    {
        id: 'managed_identity',
        label: 'Managed identity',
        hint: 'Signs in as the identity of the Azure VM or App Service QluePrint runs on. A user-assigned one goes under Advanced.',
    },
    {
        id: 'entra_password',
        label: 'Microsoft Entra password (deprecated)',
        hint: 'Deprecated by Microsoft, and fails on accounts that require MFA. Prefer Microsoft Entra MFA.',
        user: 'Account',
        password: true,
        warn: true,
    },
];
const authMethod = (id: MssqlAuth) => authMethods.find((m) => m.id === id) ?? authMethods[0];

/** Each engine's names for the TLS modes, in order; MySQL has no "allow" */
const sslModes: Record<'postgres' | 'mysql', [SslMode, string][]> = {
    postgres: sslModeNames.map(({ mode, postgres }) => [mode, postgres]),
    mysql: sslModeNames.flatMap(({ mode, mysql }) => (mysql ? [[mode, mysql[0]]] : [])),
};

// connection-string.ts declares its types by hand to stay free of `@/` imports: they must match the bindings
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
void ([true, true, true] satisfies [Same<StringSslMode, SslMode>, Same<MssqlAuthKind, MssqlAuth>, Same<StringEngine, Engine>]);

const sslHints: Record<SslMode, string> = {
    disable: 'No TLS: traffic isn’t encrypted.',
    allow: 'TLS only when the server insists on it.',
    prefer: 'TLS when the server offers it. The certificate isn’t checked.',
    require: 'Always TLS. The certificate isn’t checked.',
    'verify-ca': 'Always TLS, with a certificate from a trusted CA.',
    'verify-full': 'Always TLS, with a trusted certificate that names this host.',
};

const LAST_ENGINE = 'qc-last-connect-engine';

function lastEngine(): Engine {
    try {
        const id = localStorage.getItem(LAST_ENGINE);
        return connectEngines.find((e) => e.id === id)?.id ?? 'postgres';
    } catch {
        return 'postgres';
    }
}

function defaults(engine: ConnectEngine): Values {
    return {
        host: 'localhost',
        port: String(engine.port ?? ''),
        user: engine.user,
        password: '',
        database: '',
        path: '',
        showAll: false,
        sslMode: 'prefer',
        sslCa: '',
        instance: '',
        auth: 'sql_login',
        encrypt: null,
        trustServerCertificate: false,
        tenantId: '',
        clientId: '',
        ssh: false,
        sshHost: '',
        sshPort: '22',
        sshUser: '',
        sshAuth: 'password',
        sshKeyFile: '',
        sshSecret: '',
    };
}

function editValues(edit: SavedConnection): Values {
    const { config } = edit;
    const base = defaults(connectEngine(config.kind));
    if (config.kind === 'sqlite') return { ...base, path: config.path };
    const { host, port, user, database, showAllDatabases } = config;
    const { ssh } = config;
    const tunnel = ssh
        ? { ssh: true, sshHost: ssh.host, sshPort: String(ssh.port), sshUser: ssh.user, sshAuth: ssh.auth, sshKeyFile: ssh.keyFile ?? '' }
        : {};
    const server = { ...base, ...tunnel, host, port: String(port), user, database, showAll: showAllDatabases ?? false };
    if (config.kind !== 'mssql') return { ...server, sslMode: config.sslMode ?? 'prefer', sslCa: config.sslCa ?? '' };
    const { instance, auth, encrypt, trustServerCertificate, tenantId, clientId } = config;
    return { ...server, instance: instance ?? '', auth, encrypt, trustServerCertificate, tenantId: tenantId ?? '', clientId: clientId ?? '' };
}

function tunnelOf(v: Values): SshTunnel | undefined {
    if (!v.ssh) return undefined;
    const tunnel = { host: v.sshHost.trim(), port: Number(v.sshPort), user: v.sshUser.trim(), auth: v.sshAuth };
    return v.sshAuth === 'key_file' ? { ...tunnel, keyFile: v.sshKeyFile.trim() } : tunnel;
}

function requestOf(engine: ConnectEngine, v: Values): ConnectRequest {
    if (engine.kind === 'sqlite') return { kind: 'sqlite', path: v.path.trim() };
    const server = {
        host: v.host.trim(),
        port: Number(v.port),
        database: v.database.trim(),
        showAllDatabases: v.showAll,
        ssh: tunnelOf(v),
        // An agent has no secret; a blank one keeps the saved one when the tunnel is unchanged
        sshSecret: v.ssh && v.sshAuth !== 'agent' ? v.sshSecret : '',
    };
    if (engine.kind !== 'mssql')
        return { kind: engine.kind, ...server, user: v.user.trim(), password: v.password, sslMode: v.sslMode, sslCa: v.sslCa.trim() };
    const method = authMethod(v.auth);
    return {
        kind: 'mssql',
        ...server,
        instance: v.instance.trim(),
        // Interactive sign-in keeps the account that signed in; the Azure CLI and managed identity have none
        user: method.user || v.auth === 'entra_interactive' ? v.user.trim() : '',
        password: method.password ? v.password : '',
        auth: v.auth,
        encrypt: encrypts(v),
        trustServerCertificate: v.trustServerCertificate,
        tenantId: v.tenantId.trim(),
        clientId: v.clientId.trim(),
    };
}

const isPort = (text: string) => {
    const port = Number(text);
    return Number.isInteger(port) && port >= 1 && port <= 65535;
};

/** `<database> on <host>`, the file name for SQLite; the port only when it isn't the usual one */
function defaultName(engine: ConnectEngine, v: Values) {
    if (engine.kind === 'sqlite') return v.path.split(/[\\/]/).pop() ?? '';
    const host = serverName(v.host.trim() || 'localhost', engine.kind === 'mssql' ? v.instance : '');
    const where = isPort(v.port) && Number(v.port) !== engine.port ? `${host}:${v.port}` : host;
    return `${v.database.trim() || engineName[engine.id]} on ${where}`;
}

/** The parsed string's engine, or why it can't be used here (an edit keeps its driver: the saved password belongs to it) */
function engineFor(parsed: Parsed, current: ConnectEngine, fixed: boolean): Engine | { error: string } {
    const kind = connectEngine(parsed.engine).kind;
    // mysql:// is fine for MariaDB and the other way round: same driver
    if (kind === current.kind) return current.id;
    if (fixed) return { error: `This connection is ${engineName[current.id]}; the string is for ${engineName[parsed.engine]}.` };
    return parsed.engine;
}

function fromParsed(p: Parsed, prev: Values): Values {
    // The generated string leaves the password out, so a string without one keeps the typed one. No
    // string names a tenant or the app's client ID, so those stay too
    return {
        ...prev,
        host: p.host ?? '',
        port: String(p.port ?? ''),
        user: p.user ?? '',
        database: p.database ?? '',
        path: p.path ?? '',
        password: p.password ?? prev.password,
        sslMode: p.sslMode ?? 'prefer',
        sslCa: p.sslCa ?? '',
        instance: p.instance ?? '',
        auth: p.auth ?? 'sql_login',
        encrypt: p.encrypt ?? null,
        trustServerCertificate: p.trustServerCertificate ?? false,
        clientId: p.clientId ?? prev.clientId,
    };
}

/** What is wrong with each field that has a rule, keyed by its input's `data-check` */
type FieldName = 'name' | 'host' | 'port' | 'user' | 'path' | 'string' | 'sshHost' | 'sshPort' | 'sshUser' | 'sshKey';

type Checks = ReturnType<typeof useFieldChecks<FieldName>>;

const PORT_ERROR = 'Port must be a number from 1 to 65535.';

/** A host and its port in one row: the database server's, or the SSH server's. `name` also names the row's ids */
function HostPortRow({
    label,
    name,
    host,
    port,
    onHost,
    onPort,
    hostCheck,
    portCheck,
    checks,
    hint,
    placeholder,
}: {
    label: string;
    name: string;
    host: string;
    port: string;
    onHost: (host: string) => void;
    onPort: (port: string) => void;
    hostCheck: FieldName;
    portCheck: FieldName;
    checks: Checks;
    hint?: string;
    placeholder?: string;
}) {
    const portName = name.replace(/host$/, 'port');
    return (
        <GroupRow label={label} id={`connect-${name}`} error={checks.errorOf(hostCheck)} hint={hint}>
            <Input
                {...checks.field(hostCheck)}
                name={name}
                value={host}
                onChange={(e) => onHost(e.target.value)}
                placeholder={placeholder}
                autoComplete="off"
                spellCheck={false}
                required
            />
            <GroupInline label="Port" id={`connect-${portName}`} error={checks.errorOf(portCheck)}>
                <Input
                    {...checks.field(portCheck)}
                    name={portName}
                    inputMode="numeric"
                    value={port}
                    onChange={(e) => onPort(e.target.value)}
                    autoComplete="off"
                    required
                />
            </GroupInline>
        </GroupRow>
    );
}

function Field({ label, name, error, ...props }: { label: string; name: string; error?: string } & ComponentProps<typeof Input>) {
    return (
        <GroupRow label={label} id={`connect-${name}`} error={error}>
            <Input name={name} autoComplete="off" spellCheck={false} {...props} />
        </GroupRow>
    );
}

/** A field that can be shown, to check what was typed or pasted */
function PasswordField({
    label = 'Password',
    name = 'password',
    ...props
}: {
    value: string;
    onChange: ComponentProps<'input'>['onChange'];
    placeholder?: string;
    label?: string;
    name?: string;
}) {
    const [shown, setShown] = useState(false);
    const Icon = shown ? HideIcon : ShowIcon;
    return (
        <GroupRow label={label} id={`connect-${name}`}>
            <Input name={name} type={shown ? 'text' : 'password'} autoComplete="off" spellCheck={false} {...props} />
            <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Show ${label.toLowerCase()}`}
                title={`Show ${label.toLowerCase()}`}
                aria-pressed={shown}
                onClick={() => setShown(!shown)}
            >
                <Icon aria-hidden />
            </Button>
        </GroupRow>
    );
}

/** Free text until "Browse" loads the server's databases with the fields above, then a list to pick from */
function DatabaseField({
    value,
    onChange,
    placeholder,
    request,
}: {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    request: () => ConnectRequest;
}) {
    const [databases, setDatabases] = useState<string[] | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);

    async function browse() {
        setError('');
        setLoading(true);
        try {
            const found = await connecting.listDatabases(request());
            if (found.length) setDatabases(found);
            else setError('No databases found on this server.');
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setLoading(false);
        }
    }

    return (
        <GroupRow label="Database" id="connect-database" error={error}>
            {databases ? (
                <Select value={value || undefined} onValueChange={onChange}>
                    <SelectTrigger>
                        <SelectValue placeholder={placeholder} />
                    </SelectTrigger>
                    <SelectContent position="popper">
                        {databases.map((name) => (
                            <SelectItem key={name} value={name}>
                                {name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            ) : (
                <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoComplete="off" spellCheck={false} />
            )}
            <Button type="button" variant="ghost" onClick={browse} disabled={loading}>
                {loading ? 'Loading…' : 'Browse'}
            </Button>
        </GroupRow>
    );
}

// Matches the tiles' grid-cols-2, for Up/Down
const COLUMNS = 2;

/** Arrow keys move between the tiles; Tab and Enter work as for any button */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    const delta = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[event.key];
    if (!delta) return;
    const tiles = [...event.currentTarget.querySelectorAll('button')];
    const next = tiles[tiles.indexOf(document.activeElement as HTMLButtonElement) + delta];
    if (!next) return;
    event.preventDefault();
    next.focus();
}

function PickEngine({ selected, onPick }: { selected: Engine; onPick: (id: Engine) => void }) {
    return (
        <Enter x={-16} className="grid min-h-0 gap-4 overflow-y-auto">
            <DialogHeader>
                <DialogTitle>Connect to a database</DialogTitle>
                <DialogDescription>Pick the type of database to connect to.</DialogDescription>
            </DialogHeader>
            <div role="group" aria-label="Database type" className="grid grid-cols-2 gap-1" onKeyDown={moveFocus}>
                {connectEngines.map((e) => (
                    <button
                        key={e.id}
                        type="button"
                        autoFocus={e.id === selected}
                        onClick={() => onPick(e.id)}
                        className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-left inset-ring-1 inset-ring-edge transition-colors hover:bg-fill focus-visible:ring-3 focus-visible:ring-ring/70 focus-visible:outline-none"
                    >
                        <EngineLogo id={e.id} className="size-7 flex-none" />
                        <span className="min-w-0">
                            <span className="block font-medium">{engineName[e.id]}</span>
                            <span className="block text-xs text-fg4">{e.port ? `port ${e.port}` : 'file'}</span>
                        </span>
                    </button>
                ))}
            </div>
        </Enter>
    );
}

type Test = 'testing' | { ok: true } | { error: string } | null;

const notSet = <span className="text-fg3">Not set</span>;

/** What a valid string was read as, so a typo shows before connecting */
function Understood({ parsed, password }: { parsed: Parsed; password: string }) {
    if (parsed.engine === 'sqlite')
        return (
            <div className="px-3 font-mono text-xs">
                <Facts rows={[['File', parsed.path]]} />
            </div>
        );
    const mssql = parsed.engine === 'mssql';
    const method = authMethod(parsed.auth ?? 'sql_login');
    const rows: [string, ReactNode][] = [
        ['Host', parsed.host],
        ['Port', parsed.port],
        ...(parsed.instance ? [['Instance', parsed.instance] as [string, ReactNode]] : []),
        ['Database', parsed.database ?? notSet],
    ];
    if (mssql) rows.push(['Sign-in', method.label]);
    if (!mssql || method.user || parsed.auth === 'entra_interactive') rows.push(['User', parsed.user ?? notSet]);
    if (!mssql || method.password) rows.push(['Password', parsed.password ? '••• (from the string)' : password ? '••• (from Fields)' : notSet]);
    if (parsed.clientId) rows.push(['Identity', parsed.clientId]);
    if (parsed.sslMode) {
        const names = sslModes[parsed.engine === 'postgres' ? 'postgres' : 'mysql'];
        rows.push(['SSL', names.find(([mode]) => mode === parsed.sslMode)?.[1] ?? parsed.sslMode]);
    }
    if (parsed.sslCa) rows.push(['CA file', parsed.sslCa]);
    if (parsed.encrypt !== undefined) rows.push(['Encrypt', parsed.encrypt ? 'Yes' : 'No']);
    if (parsed.trustServerCertificate !== undefined) rows.push(['Trust certificate', parsed.trustServerCertificate ? 'Yes' : 'No']);
    return (
        <div className="px-3 font-mono text-xs">
            <Facts rows={rows} />
        </div>
    );
}

/** Postgres and MySQL: the TLS mode, and a CA file for the modes that check the certificate */
function SslRows({ kind, values, change }: { kind: 'postgres' | 'mysql'; values: Values; change: (patch: Partial<Values>) => void }) {
    // MySQL has no "allow": it reads as preferred
    const mode = kind === 'mysql' && values.sslMode === 'allow' ? 'prefer' : values.sslMode;
    return (
        <>
            <GroupRow label="SSL" id="connect-ssl" hint={sslHints[mode]}>
                <Select value={mode} onValueChange={(sslMode) => change({ sslMode: sslMode as SslMode })}>
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                        {sslModes[kind].map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                                {label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </GroupRow>
            {mode.startsWith('verify') && (
                <Field
                    label="CA certificate"
                    name="ssl-ca"
                    value={values.sslCa}
                    onChange={(e) => change({ sslCa: e.target.value })}
                    placeholder="Bundled public CAs"
                    className="font-mono text-xs"
                />
            )}
        </>
    );
}

const sshMethods: { id: SshAuth; label: string; hint?: string }[] = [
    { id: 'password', label: 'Password' },
    { id: 'key_file', label: 'Key file', hint: 'An OpenSSH or PEM private key. QluePrint keeps the path, not the key.' },
    { id: 'agent', label: 'SSH agent', hint: 'Signs in with the keys your agent holds. The first five are tried.' },
];

/** Reaching the database through an SSH server: where it is and how to sign in to it */
function SshGroup({
    values,
    change,
    edit,
    checks,
}: {
    values: Values;
    change: (patch: Partial<Values>) => void;
    edit?: SavedConnection;
    checks: Checks;
}) {
    const method = sshMethods.find((m) => m.id === values.sshAuth) ?? sshMethods[0];
    const group = useRef<HTMLDivElement>(null);
    // Turning the tunnel on, or opening a connection that has one, brings its settings into view
    useEffect(() => {
        if (!values.ssh) return;
        group.current?.scrollIntoView({ block: 'nearest', behavior: motion() === 'off' ? 'auto' : 'smooth' });
        // Choosing a key file adds rows, so the group is brought into view again
    }, [values.ssh, values.sshAuth]);
    // A blank secret keeps the saved one only for the same sign-in method (Rust also needs the same server and user)
    const keeps = edit?.config.kind !== 'sqlite' && edit?.config.ssh?.auth === values.sshAuth;
    return (
        <Group ref={group} heading="SSH tunnel">
            <GroupRow wide id="connect-ssh" label="Connect through SSH" hint="For a database that only an SSH server can reach">
                <Switch checked={values.ssh} onCheckedChange={(ssh) => change({ ssh })} />
            </GroupRow>
            {values.ssh && (
                <>
                    <HostPortRow
                        label="SSH host"
                        name="ssh-host"
                        host={values.sshHost}
                        port={values.sshPort}
                        onHost={(sshHost) => change({ sshHost })}
                        onPort={(sshPort) => change({ sshPort })}
                        hostCheck="sshHost"
                        portCheck="sshPort"
                        checks={checks}
                        placeholder="bastion.example.com"
                    />
                    <Field
                        label="SSH user"
                        {...checks.field('sshUser')}
                        name="ssh-user"
                        error={checks.errorOf('sshUser')}
                        value={values.sshUser}
                        onChange={(e) => change({ sshUser: e.target.value })}
                        required
                    />
                    <GroupRow label="Method" id="connect-ssh-auth" hint={method.hint}>
                        <Select value={values.sshAuth} onValueChange={(sshAuth) => change({ sshAuth: sshAuth as SshAuth, sshSecret: '' })}>
                            <SelectTrigger>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent position="popper">
                                {sshMethods.map((m) => (
                                    <SelectItem key={m.id} value={m.id}>
                                        {m.label}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </GroupRow>
                    {values.sshAuth === 'key_file' && (
                        <Field
                            label="Key file"
                            {...checks.field('sshKey')}
                            name="ssh-key"
                            error={checks.errorOf('sshKey')}
                            value={values.sshKeyFile}
                            onChange={(e) => change({ sshKeyFile: e.target.value })}
                            placeholder="~/.ssh/id_ed25519"
                            className="font-mono text-xs"
                            required
                        />
                    )}
                    {values.sshAuth !== 'agent' && (
                        <PasswordField
                            label={values.sshAuth === 'password' ? 'SSH password' : 'Passphrase'}
                            name="ssh-secret"
                            value={values.sshSecret}
                            onChange={(e) => change({ sshSecret: e.target.value })}
                            placeholder={keeps ? 'Unchanged' : values.sshAuth === 'key_file' ? 'None' : undefined}
                        />
                    )}
                </>
            )}
            {values.ssh && (
                <p className="px-3 pb-1 text-xs text-fg3">
                    The tunnel protects the traffic as far as the SSH server. From there to the database, only the SSL setting does.
                </p>
            )}
        </Group>
    );
}

/** "Sign in with Microsoft": the browser sign-in runs in Rust, which keeps the token; only the account comes back */
function MicrosoftSignIn({ values, onSignedIn }: { values: Values; onSignedIn: (account: string) => void }) {
    const [state, setState] = useState<'idle' | 'waiting' | { error: string }>('idle');
    const cancelled = useRef(false);

    async function signIn() {
        cancelled.current = false;
        setState('waiting');
        try {
            onSignedIn(await commands.entraSignIn(values.tenantId.trim(), values.clientId.trim(), values.user.trim()));
            setState('idle');
        } catch (err) {
            setState(cancelled.current ? 'idle' : { error: errorMessage(err) });
        }
    }

    function cancel() {
        cancelled.current = true;
        void commands.entraCancelSignIn();
    }

    return (
        <GroupRow
            label="Account"
            id="connect-account"
            hint={
                state === 'waiting' && (
                    <span role="status" className="flex items-center gap-2">
                        <Spinner className="size-4" />
                        Finish signing in in your browser…
                    </span>
                )
            }
            error={typeof state === 'object' && state.error}
        >
            <p className="min-w-0 flex-1 truncate px-2.5 leading-7" title={values.user || undefined}>
                {values.user || <span className="text-fg3">Not signed in</span>}
            </p>
            {state === 'waiting' ? (
                <Button type="button" variant="ghost" onClick={cancel}>
                    Cancel sign-in
                </Button>
            ) : (
                <Button id="connect-account" type="button" variant="ghost" onClick={signIn}>
                    {values.user ? 'Switch account' : 'Sign in with Microsoft'}
                </Button>
            )}
        </GroupRow>
    );
}

/** SQL Server's sign-in: the method, then what it needs */
function MssqlLogin({
    values,
    change,
    edit,
    checks,
}: {
    values: Values;
    change: (patch: Partial<Values>) => void;
    edit?: SavedConnection;
    checks: Checks;
}) {
    const method = authMethod(values.auth);
    // An empty password keeps the saved one only when it was saved for the same kind of sign-in
    const keeps = edit?.config.kind === 'mssql' && edit.config.auth === values.auth;
    return (
        <>
            <GroupRow
                label="Method"
                id="connect-auth"
                hint={method.hint && <span className={method.warn ? 'text-info' : undefined}>{method.hint}</span>}
            >
                <Select value={values.auth} onValueChange={(auth) => change({ auth: auth as MssqlAuth, password: '' })}>
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                        {authMethods.map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                                {m.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </GroupRow>
            {method.user && (
                <>
                    <Field
                        label={method.user}
                        {...checks.field('user')}
                        name="user"
                        error={checks.errorOf('user')}
                        value={values.user}
                        onChange={(e) => change({ user: e.target.value })}
                        required
                    />
                    <PasswordField
                        value={values.password}
                        onChange={(e) => change({ password: e.target.value })}
                        placeholder={keeps ? 'Unchanged' : undefined}
                    />
                </>
            )}
            {values.auth === 'entra_interactive' && <MicrosoftSignIn values={values} onSignedIn={(user) => change({ user })} />}
        </>
    );
}

/** SQL Server's Advanced settings: encryption, and the Entra overrides its sign-in can use */
function MssqlAdvanced({ values, change }: { values: Values; change: (patch: Partial<Values>) => void }) {
    const encrypt = encrypts(values);
    const entra = values.auth === 'entra_interactive' || values.auth === 'entra_password';
    const tenant = entra || values.auth === 'azure_cli';
    return (
        <>
            <Group heading="Encryption">
                <GroupRow wide id="connect-encrypt" label="Encrypt" hint="Encrypt everything, not just the login. On for Azure SQL">
                    <Switch checked={encrypt} onCheckedChange={(on) => change({ encrypt: on })} />
                </GroupRow>
                <GroupRow
                    wide
                    id="connect-trust"
                    label="Trust server certificate"
                    hint={
                        !encrypt ? (
                            'Only used with Encrypt on'
                        ) : values.trustServerCertificate ? (
                            <span className="text-info">
                                Anyone between you and the server could pose as it. Keep this for servers you run yourself.
                            </span>
                        ) : (
                            'Accept any certificate, without checking who issued it'
                        )
                    }
                >
                    <Switch
                        checked={values.trustServerCertificate}
                        onCheckedChange={(trustServerCertificate) => change({ trustServerCertificate })}
                        disabled={!encrypt}
                    />
                </GroupRow>
            </Group>
            {(tenant || values.auth === 'managed_identity') && (
                <Group heading={values.auth === 'managed_identity' ? 'Managed identity' : 'Microsoft Entra'}>
                    {tenant && (
                        <Field
                            label="Tenant ID"
                            name="tenant"
                            value={values.tenantId}
                            onChange={(e) => change({ tenantId: e.target.value })}
                            placeholder={values.auth === 'entra_interactive' ? 'From the server' : entra ? 'organizations' : 'The CLI’s default'}
                            className="font-mono text-xs"
                        />
                    )}
                    {(entra || values.auth === 'managed_identity') && (
                        <Field
                            label="Client ID"
                            name="client"
                            value={values.clientId}
                            onChange={(e) => change({ clientId: e.target.value })}
                            placeholder={entra ? 'SQL Server driver’s' : 'System-assigned'}
                            className="font-mono text-xs"
                        />
                    )}
                </Group>
            )}
            {entra && (
                <p className="px-3 text-xs text-fg3">
                    {values.auth === 'entra_interactive' && 'Leave Tenant ID empty to use the tenant the server trusts, as for a guest account. '}
                    Signs in as Microsoft’s SQL Server driver app, which every organization already trusts. To sign in as your own app registration,
                    enter its client ID.
                </p>
            )}
        </>
    );
}

function ConnectForm({ initial, edit, onBack, onDone }: { initial: Engine; edit?: SavedConnection; onBack?: () => void; onDone: () => void }) {
    const connect = useConnections((s) => s.connect);
    const update = useConnections((s) => s.update);
    const [engineId, setEngineId] = useState(initial);
    const engine = connectEngine(engineId);
    const [values, setValues] = useState(() => (edit ? editValues(edit) : defaults(engine)));
    // The name follows the settings until the user types one
    const [ownName, setOwnName] = useState<string | null>(edit?.label ?? null);
    const name = ownName ?? defaultName(engine, values);
    const [mode, setMode] = useState<'fields' | 'string'>('fields');
    const [text, setText] = useState('');
    const [notice, setNotice] = useState('');
    const [test, setTest] = useState<Test>(null);
    const [pending, setPending] = useState(false);
    const [scrolled, setScrolled] = useState(false);
    const server = engine.kind !== 'sqlite';
    const mssql = engine.kind === 'mssql';
    // A saved tunnel is part of the settings being edited: don't hide it under a closed Advanced
    const [sshOpen] = useState(values.ssh);

    const parsed = mode === 'string' ? parseConnectionString(text) : null;
    const target = parsed?.ok ? engineFor(parsed.value, engine, !!edit) : null;
    const stringError = parsed && (!parsed.ok ? parsed.error : typeof target === 'object' && target ? target.error : '');

    const checks = useFieldChecks<FieldName>({
        name: !name.trim() && 'Give the connection a name.',
        host: !values.host.trim() && 'Enter the server’s host name, such as localhost.',
        port: !isPort(values.port) && PORT_ERROR,
        user: !values.user.trim() && 'Enter the user name to sign in with.',
        path: !values.path.trim() && 'Enter the path to the database file.',
        string: stringError || false,
        sshHost: values.ssh && !values.sshHost.trim() && 'Enter the SSH server’s host name.',
        sshPort: values.ssh && !isPort(values.sshPort) && PORT_ERROR,
        sshUser: values.ssh && !values.sshUser.trim() && 'Enter the user name to sign in to the SSH server with.',
        sshKey: values.ssh && values.sshAuth === 'key_file' && !values.sshKeyFile.trim() && 'Enter the path to the private key file.',
    });
    const form = useRef<HTMLFormElement>(null);

    function change(patch: Partial<Values>) {
        setValues((v) => ({ ...v, ...patch }));
        setTest(null);
        setNotice('');
    }

    /** Fills every field from a connection string; false if it isn't one this dialog can use */
    function apply(input: string): boolean {
        const result = parseConnectionString(input);
        if (!result.ok) return false;
        const id = engineFor(result.value, engine, !!edit);
        if (typeof id === 'object') return false;
        setEngineId(id);
        setValues((v) => fromParsed(result.value, v));
        setTest(null);
        return true;
    }

    // Pasting a whole connection string into any field (but the password) fills them all
    function onPaste(event: ClipboardEvent<HTMLDivElement>) {
        if ((event.target as HTMLInputElement).type === 'password') return;
        const pasted = event.clipboardData.getData('text');
        if (!apply(pasted)) return;
        event.preventDefault();
        setNotice('Filled in from the pasted connection string.');
    }

    function switchMode(next: string) {
        if (next === 'string') setText(toConnectionString(engineId, { ...values, encrypt: encrypts(values) }));
        setMode(next as 'fields' | 'string');
        setNotice('');
    }

    async function runTest() {
        if (!checks.check(form.current)) return;
        setTest('testing');
        try {
            await connecting.testConnection(requestOf(engine, values), edit?.id ?? null);
            setTest({ ok: true });
        } catch (err) {
            setTest({ error: errorMessage(err) });
        }
    }

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        // Submit stays enabled, so a bad field is pointed at instead of leaving a dead button
        if (!checks.check(form.current)) return;
        // One status line: a failed Connect replaces a test's result instead of stacking under it
        setTest(null);
        setPending(true);
        try {
            const request = requestOf(engine, values);
            await (edit ? update(edit.id, request, name) : connect(request, name));
            try {
                localStorage.setItem(LAST_ENGINE, engineId);
            } catch {
                // Only a convenience: the next dialog starts on PostgreSQL instead
            }
            onDone();
        } catch (err) {
            setTest({ error: errorMessage(err) });
        } finally {
            setPending(false);
        }
    }

    return (
        <Enter x={edit ? 0 : 16} className="flex min-h-0 flex-col gap-4">
            <DialogHeader>
                <div className="flex items-center gap-2 pr-6">
                    {onBack && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={onBack}
                            className="-ml-1.5"
                            aria-label="Back to database types"
                            title="Back"
                        >
                            <PreviousIcon />
                        </Button>
                    )}
                    <EngineLogo id={engineId} className="size-5 flex-none" />
                    <DialogTitle className="truncate">{edit ? `Edit ${edit.label}` : `New ${engineName[engineId]} connection`}</DialogTitle>
                </div>
                <DialogDescription>
                    {edit
                        ? 'Saved once the new settings connect. Leave the password empty to keep the saved one.'
                        : 'Saved on this device. Passwords and sign-ins go into your system’s credential store.'}
                </DialogDescription>
            </DialogHeader>

            <form ref={form} noValidate className="flex min-h-0 flex-col gap-4" onSubmit={onSubmit}>
                {/* Scrolls when long, so the footer stays in view; the padding keeps focus rings whole */}
                {/* Scrolled content fades out at the top edge instead of being cut flush under the header */}
                <div
                    onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
                    className={cn(
                        '-m-1 flex min-h-0 flex-col gap-3 overflow-y-auto p-1',
                        scrolled && '[mask-image:linear-gradient(to_bottom,transparent,black_12px)]',
                    )}
                >
                    <Group>
                        <Field
                            label="Name"
                            {...checks.field('name')}
                            name="name"
                            error={checks.errorOf('name')}
                            value={name}
                            onChange={(e) => setOwnName(e.target.value)}
                            required
                        />
                    </Group>

                    <Tabs value={mode} onValueChange={switchMode} className="gap-3">
                        <TabsList className="w-full">
                            <TabsTrigger value="fields">Fields</TabsTrigger>
                            <TabsTrigger value="string">Connection string</TabsTrigger>
                        </TabsList>

                        <TabsContent value="fields" className="grid gap-3">
                            <div className="grid gap-3" onPaste={onPaste}>
                                {server ? (
                                    <>
                                        <Group heading="Server">
                                            <HostPortRow
                                                label="Host"
                                                name="host"
                                                host={values.host}
                                                port={values.port}
                                                onHost={(host) => change({ host })}
                                                onPort={(port) => change({ port })}
                                                hostCheck="host"
                                                portCheck="port"
                                                checks={checks}
                                                hint={values.ssh ? 'As the SSH server sees it' : undefined}
                                            />
                                            {mssql && (
                                                <Field
                                                    label="Instance"
                                                    name="instance"
                                                    value={values.instance}
                                                    onChange={(e) => change({ instance: e.target.value })}
                                                    placeholder="Default"
                                                />
                                            )}
                                            <DatabaseField
                                                value={values.database}
                                                onChange={(database) => change({ database })}
                                                placeholder={engine.noDatabase}
                                                request={() => requestOf(engine, values)}
                                            />
                                        </Group>
                                        <Group heading="Sign in">
                                            {mssql ? (
                                                <MssqlLogin values={values} change={change} edit={edit} checks={checks} />
                                            ) : (
                                                <>
                                                    <Field
                                                        label="User"
                                                        {...checks.field('user')}
                                                        name="user"
                                                        error={checks.errorOf('user')}
                                                        value={values.user}
                                                        onChange={(e) => change({ user: e.target.value })}
                                                        required
                                                    />
                                                    <PasswordField
                                                        value={values.password}
                                                        onChange={(e) => change({ password: e.target.value })}
                                                        placeholder={edit ? 'Unchanged' : undefined}
                                                    />
                                                </>
                                            )}
                                        </Group>
                                    </>
                                ) : (
                                    <>
                                        {/* shortcut: typed path, add a native file picker (tauri-plugin-dialog) when another screen needs one too */}
                                        <Group>
                                            <Field
                                                label="Database file"
                                                {...checks.field('path')}
                                                name="path"
                                                error={checks.errorOf('path')}
                                                value={values.path}
                                                onChange={(e) => change({ path: e.target.value })}
                                                placeholder="/path/to/database.db"
                                                required
                                            />
                                        </Group>
                                        {!edit && (
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                className="justify-self-start"
                                                onClick={() => {
                                                    onDone();
                                                    useLocal.getState().setCreateOpen(true, true);
                                                }}
                                            >
                                                New database file…
                                            </Button>
                                        )}
                                    </>
                                )}
                            </div>
                            {notice && (
                                <p role="status" className="px-3 text-fg3">
                                    {notice}
                                </p>
                            )}
                            {server && (
                                <details className="group" open={sshOpen || undefined}>
                                    <summary className="flex min-h-(--control) w-fit list-none items-center gap-1 rounded-md px-2 text-fg2 select-none hover:bg-fill hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/70 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                                        <ExpandIcon className="size-4 transition-transform ease-spring group-open:rotate-90" aria-hidden />
                                        Advanced
                                    </summary>
                                    <div className="mt-2 grid gap-3">
                                        <Group heading={mssql ? 'Explorer' : undefined}>
                                            {!mssql && (
                                                <SslRows kind={engine.kind === 'postgres' ? 'postgres' : 'mysql'} values={values} change={change} />
                                            )}
                                            <GroupRow
                                                wide
                                                id="connect-show-all"
                                                label="Show all databases"
                                                hint="List every database on the server, not just this one"
                                            >
                                                <Switch checked={values.showAll} onCheckedChange={(showAll) => change({ showAll })} />
                                            </GroupRow>
                                        </Group>
                                        <SshGroup values={values} change={change} edit={edit} checks={checks} />
                                        {mssql && <MssqlAdvanced values={values} change={change} />}
                                    </div>
                                </details>
                            )}
                        </TabsContent>

                        <TabsContent value="string" className="grid gap-3">
                            <Group>
                                <GroupRow label="String" id="connect-string" error={checks.errorOf('string')}>
                                    <textarea
                                        {...checks.field('string')}
                                        id="connect-string"
                                        value={text}
                                        onChange={(e) => {
                                            setText(e.target.value);
                                            apply(e.target.value);
                                        }}
                                        rows={3}
                                        placeholder={engine.example}
                                        autoComplete="off"
                                        spellCheck={false}
                                        aria-invalid={!!checks.errorOf('string')}
                                        aria-describedby={checks.errorOf('string') ? 'connect-string-error' : undefined}
                                        className="field-box w-full resize-none rounded-md px-2.5 py-1.5 font-mono text-xs break-all outline-none placeholder:text-muted-foreground"
                                    />
                                </GroupRow>
                            </Group>
                            <div aria-live="polite">
                                {parsed?.ok && !stringError && <Understood parsed={parsed.value} password={values.password} />}
                            </div>
                        </TabsContent>
                    </Tabs>
                </div>

                {/* Above the buttons, where a long server message has the dialog's full width */}
                {test && test !== 'testing' && 'error' in test && (
                    <p role="alert" className="max-h-24 flex-none overflow-y-auto px-3 text-[13px] wrap-anywhere whitespace-pre-wrap text-danger">
                        {test.error}
                    </p>
                )}
                <DialogFooter className="flex-none flex-row items-center pt-0" {...checks.footer}>
                    <Button type="button" variant="ghost" onClick={runTest} disabled={test === 'testing'}>
                        Test connection
                    </Button>
                    <p role="status" className="min-w-0 flex-1 text-[13px] text-success">
                        {test === 'testing' ? (
                            <span className="flex items-center gap-2 text-fg3">
                                <Spinner className="size-4" />
                                Testing…
                            </span>
                        ) : (
                            test && 'ok' in test && 'Connected. Nothing was saved yet.'
                        )}
                    </p>
                    <DialogClose asChild>
                        <Button type="button" variant="ghost">
                            Cancel
                        </Button>
                    </DialogClose>
                    <Button type="submit" disabled={pending}>
                        {pending ? 'Connecting…' : edit ? 'Save' : 'Connect'}
                    </Button>
                </DialogFooter>
            </form>
        </Enter>
    );
}

type ConnectDialogProps =
    | { children: ReactNode; edit?: never; open?: never; onOpenChange?: never }
    /** The caller opens it (e.g. from a menu): a new connection, or `edit` to change a saved one in place */
    | { children?: never; edit?: SavedConnection; open: boolean; onOpenChange: (open: boolean) => void };

/**
 * Wraps any trigger (children) so every "Connect" entry point opens the same dialog: pick a
 * database type, then name and set up the connection. With `edit`, the second step edits a
 * saved connection (its type stays: the saved password belongs to that server).
 */
export function ConnectDialog({ children, edit, ...controlled }: ConnectDialogProps) {
    const [ownOpen, setOwnOpen] = useState(false);
    const open = controlled.open ?? ownOpen;
    const setOpen = controlled.onOpenChange ?? setOwnOpen;
    // null: the type picker. The content unmounts on close, so each open starts over
    const [picked, setPicked] = useState<Engine | null>(null);
    const [selected, setSelected] = useState(lastEngine);

    function onOpenChange(next: boolean) {
        setOpen(next);
        if (next) setSelected(lastEngine());
        else setPicked(null);
    }

    function back() {
        setSelected(picked ?? selected);
        setPicked(null);
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {children && <DialogTrigger asChild>{children}</DialogTrigger>}
            {/* The form is wide enough for a full Azure or Fabric host; picking an engine stays compact */}
            <DialogContent className={`flex max-h-[calc(100%-2rem)] flex-col ${edit || picked ? 'sm:max-w-lg' : 'sm:max-w-md'}`}>
                {edit ? (
                    <ConnectForm initial={edit.config.kind} edit={edit} onDone={() => onOpenChange(false)} />
                ) : picked ? (
                    <ConnectForm key={picked} initial={picked} onBack={back} onDone={() => onOpenChange(false)} />
                ) : (
                    <PickEngine selected={selected} onPick={setPicked} />
                )}
            </DialogContent>
        </Dialog>
    );
}

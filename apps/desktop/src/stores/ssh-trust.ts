import { create } from 'zustand';
import { commands, type CommandError, type HostKeyInfo } from '@/bindings';

type Question = { key: HostKeyInfo; answer: (trust: boolean) => void };

/** The SSH server whose key is waiting for a yes or no; `HostKeyDialog` shows it */
export const useHostKeyPrompt = create<{ question: Question | null }>(() => ({ question: null }));

// Two connections can ask at once (a reload with several open): one dialog at a time
let line: Promise<unknown> = Promise.resolve();

function ask(key: HostKeyInfo): Promise<boolean> {
    const turn = line.then(
        () =>
            new Promise<boolean>((resolve) => {
                const answer = (trust: boolean) => {
                    useHostKeyPrompt.setState({ question: null });
                    resolve(trust);
                };
                useHostKeyPrompt.setState({ question: { key, answer } });
            }),
    );
    line = turn;
    return turn;
}

/**
 * Runs a call that connects. If the SSH server's key isn't known yet, shows its fingerprint and, when
 * the person trusts it, saves it and runs the call once more. Anything else (including a changed
 * key, which has no way through) is the call's own error.
 */
async function withHostTrust<T>(call: () => Promise<T>): Promise<T> {
    try {
        return await call();
    } catch (error) {
        const failure = error as CommandError | undefined;
        const key = failure?.code === 'ssh_host_key_unknown' ? failure.hostKey : null;
        if (!key) throw error;
        if (!(await ask(key))) {
            throw { code: 'ssh_failed', message: `You didn’t trust ${key.host}, so QluePrint didn’t connect.` } satisfies CommandError;
        }
        await commands.trustSshHost(key.host, key.port, key.fingerprint);
        return call();
    }
}

const trusting =
    <A extends unknown[], R>(command: (...args: A) => Promise<R>) =>
    (...args: A) =>
        withHostTrust(() => command(...args));

/**
 * The commands that open a connection, or reach the server through one that may have lost its SSH
 * session, so each can ask about an unknown SSH server. Use these instead of `commands` for them.
 */
export const connecting = {
    testConnection: trusting(commands.testConnection),
    listDatabases: trusting(commands.listDatabases),
    connectAndSave: trusting(commands.connectAndSave),
    connectSaved: trusting(commands.connectSaved),
    updateSaved: trusting(commands.updateSaved),
    showAllDatabases: trusting(commands.showAllDatabases),
    connectLocalDatabase: trusting(commands.connectLocalDatabase),
    connectionDatabases: trusting(commands.connectionDatabases),
    listSchemas: trusting(commands.listSchemas),
};

import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useHostKeyPrompt } from '@/stores/ssh-trust';

/** The first time an SSH server is used: its key's fingerprint, to check before trusting it */
export function HostKeyDialog() {
    const question = useHostKeyPrompt((s) => s.question);
    const key = question?.key;
    // `SHA256:` names the hash, the rest is what to compare
    const colon = key?.fingerprint.indexOf(':') ?? -1;
    const hash = key?.fingerprint.slice(0, colon);
    const digest = key?.fingerprint.slice(colon + 1);
    return (
        <AlertDialog open={!!question} onOpenChange={(open) => !open && question?.answer(false)}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>Trust this SSH server?</AlertDialogTitle>
                    <AlertDialogDescription>
                        QluePrint hasn’t connected to{' '}
                        <span translate="no">
                            {key?.host}
                            {key && key.port !== 22 ? `:${key.port}` : ''}
                        </span>{' '}
                        before. Check that this fingerprint is the one its admin gave you, or the one{' '}
                        <code translate="no" className="font-mono text-xs">
                            ssh-keygen -lf
                        </code>{' '}
                        prints for the server’s key. Then QluePrint remembers it and warns if it ever changes.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <div translate="no" className="max-w-full min-w-0 rounded-lg bg-fill px-3 py-2 text-xs">
                    <div className="text-fg3">
                        {key?.algorithm} · {hash}
                    </div>
                    <div className="overflow-x-auto pb-0.5 font-mono text-[11px] whitespace-nowrap select-text">{digest}</div>
                </div>
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={() => question?.answer(true)}>Trust and connect</AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

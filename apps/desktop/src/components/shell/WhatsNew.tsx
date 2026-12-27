import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useUi } from '@/stores/ui';
import { isTauri, version } from '@/lib/utils';
import { releasesSince } from '@/lib/changelog';
import { ReleaseNotes } from './ReleaseNotes';

/** After an update, lists what changed once. Closing it (or an update with nothing listed) marks the version as seen */
export function WhatsNew() {
    const seen = useUi((s) => s.seenVersion);
    const setSeen = useUi((s) => s.setSeenVersion);
    const shown = isTauri && seen !== version ? releasesSince(seen) : [];

    return (
        <Dialog open={shown.length > 0} onOpenChange={(open) => !open && setSeen(version)}>
            <DialogContent className="flex max-h-[calc(100%-2rem)] flex-col sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="text-lg">What’s new in QluePrint {version}</DialogTitle>
                    <DialogDescription>{seen ? `Updated from ${seen}. ` : ''}Here’s what changed since you last opened it.</DialogDescription>
                </DialogHeader>
                <div className="-mx-5 flex max-h-[22rem] min-h-0 flex-col gap-5 overflow-y-auto px-5">
                    {shown.map((r, i) => (
                        <article key={r.version} className="flex flex-col gap-3">
                            {shown.length > 1 && (
                                <h3 className="flex items-center gap-2 text-xs font-medium text-fg3">
                                    {r.version}
                                    {i === 0 && <span className="rounded-full bg-primary-soft px-1.5 py-px text-primary-text">Latest</span>}
                                </h3>
                            )}
                            <ReleaseNotes changes={r.changes} />
                        </article>
                    ))}
                </div>
                <DialogFooter className="flex-none">
                    <Button onClick={() => setSeen(version)}>Got it</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

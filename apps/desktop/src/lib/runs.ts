/** The ids of the runs in flight, per tab, so a tab's query can be stopped by the id Rust knows it by. */

/** What a run leaves on its tab: "Stopped after 3.2 s", from the last run that was stopped (the results before it
 * stay). Cleared by the next run. Whether one is in flight is the registry's to say, not the tab's */
export type RunState = { stopped: string | null };

export const idle: RunState = { stopped: null };

/** The stopped note an outcome carries, if the user stopped it */
export const stoppedOf = (outcome: object) => ('stopped' in outcome && typeof outcome.stopped === 'string' ? outcome.stopped : null);

/** Whether a `run_query`, `explain_query` or `export_query` error is the user's stop (ErrorCode::Cancelled) */
export const isStopped = (error: unknown) => (error as { code?: string } | null)?.code === 'cancelled';

/** "3.2 s" for 3,200 ms; whole milliseconds under a second */
export const elapsedText = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/**
 * Said when a run ends because it was stopped. Rust's own message ("Stopped by the user.") is just that; any
 * other one (the server didn't confirm in time) is a warning the person needs, so it's kept after the time.
 */
export function stoppedText(ms: number, message: string) {
    const text = `Stopped after ${elapsedText(ms)}`;
    const note = message.trim();
    if (/^stopped by the user\.?$/i.test(note)) return text;
    // "Stopped, but the server didn’t confirm…" reads on from the time
    return note.startsWith('Stopped,') ? text + note.slice('Stopped'.length) : `${text}. ${note}`;
}

/** `cancel` stops one run by id on the Rust side. This is the only record of what is running */
export function createRuns(cancel: (runId: string) => unknown) {
    const live = new Map<string, Set<string>>();
    const stopping = new Set<string>();
    return {
        /** A new run of `tab`; call `end` with the same id when it settles, however it ends */
        start(tab: string) {
            const runId = crypto.randomUUID();
            live.set(tab, (live.get(tab) ?? new Set()).add(runId));
            return runId;
        },
        end(tab: string, runId: string) {
            const ids = live.get(tab);
            ids?.delete(runId);
            if (ids && !ids.size) {
                live.delete(tab);
                stopping.delete(tab);
            }
        },
        /** Stops everything `tab` has running. Harmless when nothing is, or when a run has just ended: ids are never reused */
        stop(tab: string) {
            const ids = live.get(tab);
            if (!ids) return;
            stopping.add(tab);
            // A rejected or throwing cancel (the app is closing) has nothing to tell the person: the run still settles
            for (const id of ids)
                void Promise.resolve()
                    .then(() => cancel(id))
                    .catch(() => {});
        },
        running: (tab: string) => live.has(tab),
        /** Stop was pressed and what it stopped hasn't settled yet */
        stopping: (tab: string) => stopping.has(tab),
    };
}

/** The run key of a tab's whole-table export, apart from its queries so Stop on one doesn't end the other */
export const exportKey = (tab: string) => `export:${tab}`;

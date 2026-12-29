import { create } from 'zustand';

/** The table a CSV import is for, as the backend names it */
export type ImportTo = { id: string; database: string; schema: string; table: string };

type ImportState = {
    /** Set while the dialog is open; `seq` makes each opening a fresh form */
    request: { seq: number; target: ImportTo } | null;
    open: (target: ImportTo) => void;
    close: () => void;
};

let seq = 0;

/** The one import dialog for the window, opened from the explorer's table menu and a table tab's toolbar */
export const useImport = create<ImportState>()((set) => ({
    request: null,
    open: (target) => set({ request: { seq: ++seq, target } }),
    close: () => set({ request: null }),
}));

import { useEffect, useMemo, useRef, type RefObject } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import { baseOptions, fontFamily, monaco, THEME } from '@/lib/monaco';
import { useUi } from '@/stores/ui';

const LANGUAGE = 'qluejson';
// How long after the last keystroke the editor tells its owner the text changed
const CHANGE_PAUSE = 250;

let registered = false;
/** A small JSON grammar: the slim Monaco build has only PostgreSQL's. Keys, strings, numbers, words and punctuation take the SQL editor's token colours */
function registerJson() {
    if (registered) return;
    registered = true;
    monaco.languages.register({ id: LANGUAGE });
    monaco.languages.setMonarchTokensProvider(LANGUAGE, {
        tokenizer: {
            root: [
                [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'keyword'],
                [/"(?:[^"\\]|\\.)*"/, 'string'],
                [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
                [/\b(?:true|false|null)\b/, 'predefined'],
                [/[{}[\],:]/, 'delimiter'],
            ],
        },
    });
}

const options: monaco.editor.IStandaloneEditorConstructionOptions = {
    ...baseOptions,
    padding: { top: 6, bottom: 6 },
    wordWrap: 'off',
    renderLineHighlight: 'none',
    // A megabyte of text: nothing that scans it on each key
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    occurrencesHighlight: 'off',
    selectionHighlight: false,
    matchBrackets: 'never',
    bracketPairColorization: { enabled: false },
    guides: { indentation: false },
    hover: { enabled: 'off' },
    links: false,
    stickyScroll: { enabled: false },
    ariaLabel: 'JSON text',
    // The textarea path: the same on every webview, and what the keyboard drivers of the tests type into
    editContext: false,
};

/** What the owner can ask of the editor: the text in it now, and a replacement that stays undoable */
export type TextHandle = { read: () => string; write: (text: string) => void };

/**
 * The text view of a big document. A native textarea re-lays out all of its text on every key (about 120 ms for
 * 1.7 MB, in any browser), while Monaco draws only the lines in view. Uncontrolled: it owns the text, `handle`
 * gives it out whole, and `onChange` follows a pause in the typing
 */
export default function JsonTextEditor({
    initial,
    readOnly,
    handle,
    onChange,
    onApply,
}: {
    initial: string;
    readOnly: boolean;
    handle: RefObject<TextHandle | null>;
    onChange: (text: string) => void;
    onApply: () => void;
}) {
    const fontEpoch = useUi((s) => s.fontEpoch);
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const apply = useRef(onApply);
    apply.current = onApply;
    useEffect(
        () => () => {
            clearTimeout(timer.current);
            handle.current = null;
        },
        [handle],
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the font is read when the epoch moves
    const all = useMemo(() => ({ ...options, readOnly, fontFamily: fontFamily() }), [readOnly, fontEpoch]);
    const mount: OnMount = (editor) => {
        handle.current = {
            read: () => editor.getValue(),
            write: (text) => {
                const model = editor.getModel();
                if (model) editor.executeEdits('format', [{ range: model.getFullModelRange(), text }]);
            },
        };
        // Monaco's own Ctrl+Enter opens a line; here it applies, as in the fields view
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => apply.current());
        editor.focus();
    };
    return (
        <Editor
            language={LANGUAGE}
            theme={THEME}
            defaultValue={initial}
            beforeMount={registerJson}
            onMount={mount}
            onChange={() => {
                clearTimeout(timer.current);
                timer.current = setTimeout(() => onChange(handle.current?.read() ?? ''), CHANGE_PAUSE);
            }}
            options={all}
            loading={null}
        />
    );
}

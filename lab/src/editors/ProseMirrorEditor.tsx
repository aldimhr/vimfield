import { useEffect, useRef } from 'react';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { schema } from 'prosemirror-schema-basic';
import { keymap } from 'prosemirror-keymap';
import { history, redo, undo } from 'prosemirror-history';
import { baseKeymap } from 'prosemirror-commands';

interface Props {
  onReady: (view: EditorView) => void;
}

export function ProseMirrorEditor({ onReady }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const readyRef = useRef(onReady);

  useEffect(() => {
    readyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('first paragraph')]),
      schema.node('paragraph', null, [schema.text('second paragraph')]),
    ]);

    const view = new EditorView(host, {
      state: EditorState.create({
        doc,
        plugins: [
          history(),
          keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo }),
          keymap(baseKeymap),
        ],
      }),
    });

    readyRef.current(view);
    return () => view.destroy();
  }, []);

  return <div ref={hostRef} data-surface="pm" className="editor-host" />;
}

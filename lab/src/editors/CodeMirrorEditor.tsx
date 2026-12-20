import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

interface Props {
  onReady: (view: EditorView) => void;
}

export function CodeMirrorEditor({ onReady }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const readyRef = useRef(onReady);

  useEffect(() => {
    readyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const view = new EditorView({
      state: EditorState.create({
        doc: 'first line\nsecond line\nthird line',
        extensions: [basicSetup],
      }),
      parent: host,
    });

    readyRef.current(view);
    return () => view.destroy();
  }, []);

  return <div ref={hostRef} data-surface="cm6" className="editor-host" />;
}

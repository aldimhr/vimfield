import { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';

self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

// Mimic AMD-loaded Monaco pages (VS Code web, LeetCode) that expose the
// namespace on window; the page-world helper finds editors via this global.
(window as unknown as { monaco?: typeof monaco }).monaco ??= monaco;

interface Props {
  onReady: (editor: monaco.editor.IStandaloneCodeEditor) => void;
}

export function MonacoEditor({ onReady }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const readyRef = useRef(onReady);

  useEffect(() => {
    readyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const editor = monaco.editor.create(host, {
      value: 'first line\nsecond line\nthird line',
      language: 'plaintext',
      minimap: { enabled: false },
      lineNumbers: 'on',
      scrollBeyondLastLine: false,
      automaticLayout: true,
      fontSize: 13,
    });

    readyRef.current(editor);
    return () => editor.dispose();
  }, []);

  return <div ref={hostRef} data-surface="monaco" className="editor-host monaco-host" />;
}

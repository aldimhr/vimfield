import { useEffect, useRef } from 'react';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  createEditor,
  type LexicalEditor as LexicalEditorType,
} from 'lexical';
import { registerPlainText } from '@lexical/plain-text';

interface Props {
  onReady: (editor: LexicalEditorType) => void;
}

export function LexicalEditor({ onReady }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const readyRef = useRef(onReady);

  useEffect(() => {
    readyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const editor = createEditor({
      namespace: 'vi-lab',
      onError: (error) => {
        throw error;
      },
    });
    registerPlainText(editor);

    host.contentEditable = 'true';
    editor.setRootElement(host);
    editor.update(
      () => {
        const root = $getRoot();
        root.clear();
        const first = $createParagraphNode();
        first.append($createTextNode('first paragraph'));
        const second = $createParagraphNode();
        second.append($createTextNode('second paragraph'));
        root.append(first, second);
      },
      { discrete: true },
    );

    readyRef.current(editor);
    return () => {
      editor.setRootElement(null);
    };
  }, []);

  return <div ref={hostRef} data-surface="lexical" className="editor-host" />;
}

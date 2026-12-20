import { useMemo } from 'react';
import { createEditor, type Descendant } from 'slate';
import { Editable, Slate, withReact } from 'slate-react';
import { withHistory } from 'slate-history';

interface Props {
  onReady: (editor: ReturnType<typeof createEditor>) => void;
}

const initialValue = [
  { type: 'paragraph', children: [{ text: 'first paragraph' }] },
  { type: 'paragraph', children: [{ text: 'second paragraph' }] },
] as unknown as Descendant[];

export function SlateEditor({ onReady }: Props) {
  const editor = useMemo(() => withHistory(withReact(createEditor())), []);
  onReady(editor);

  return (
    <div data-surface="slate" className="editor-host">
      <Slate editor={editor} initialValue={initialValue}>
        <Editable style={{ minHeight: 72, padding: 8, outline: 'none' }} />
      </Slate>
    </div>
  );
}

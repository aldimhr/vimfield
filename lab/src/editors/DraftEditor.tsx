import { useRef, useState } from 'react';
import { ContentState, Editor, EditorState, convertToRaw } from 'draft-js';

interface Props {
  onReady: (getText: () => string) => void;
}

export function DraftEditor({ onReady }: Props) {
  const [editorState, setEditorState] = useState<EditorState>(() =>
    EditorState.createWithContent(
      ContentState.createFromText('first paragraph\nsecond paragraph'),
    ),
  );
  const stateRef = useRef(editorState);
  stateRef.current = editorState;

  onReady(() => {
    const raw = convertToRaw(stateRef.current.getCurrentContent());
    return raw.blocks.map((block) => block.text).join('\n');
  });

  return (
    <div data-surface="draft" className="editor-host">
      <Editor
        editorState={editorState}
        onChange={(next: EditorState) => {
          stateRef.current = next;
          setEditorState(next);
        }}
      />
    </div>
  );
}

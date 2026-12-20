import { createRoot } from 'react-dom/client';
import { ProseMirrorEditor } from './editors/ProseMirrorEditor';

function FrameworkFrame() {
  return (
    <div style={{ padding: 10, fontFamily: 'system-ui, sans-serif' }}>
      <div style={{ fontSize: 12, color: '#667085', marginBottom: 4 }}>
        ProseMirror inside an iframe
      </div>
      <ProseMirrorEditor
        onReady={(view) => {
          (window as unknown as { __framePM?: unknown }).__framePM = view;
        }}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<FrameworkFrame />);

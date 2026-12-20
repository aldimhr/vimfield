import { useEffect, useRef } from 'react';

/**
 * Mimics a canvas/virtual editor such as Google Docs or Word Online: painted
 * pixels, a hidden offscreen contenteditable helper, and no DOM text buffer the
 * extension can drive in place.
 */
export function HostileCanvas() {
  const helperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#111827';
    ctx.font = '14px system-ui, sans-serif';
    ctx.fillText('Canvas-rendered document', 16, 30);
    ctx.fillStyle = '#667085';
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText('Click here to get the scratch-buffer hint.', 16, 54);
  }, []);

  return (
    <div
      data-surface="canvas-hostile"
      tabIndex={0}
      onClick={() => helperRef.current?.focus()}
      style={{
        border: '1px solid #b9c0cc',
        borderRadius: 6,
        background: '#fff',
        padding: 8,
        cursor: 'text',
        outline: 'none',
      }}
    >
      <canvas
        ref={canvasRef}
        width={440}
        height={76}
        style={{ display: 'block', width: '100%', height: 76 }}
      />
      <p data-surface="canvas-selectable" style={{ margin: '6px 0 0', fontSize: 13 }}>
        Selectable text for scratch prefill.
      </p>
      <div
        ref={helperRef}
        className="docs-texteventtarget docs-texteventtarget-iframe"
        contentEditable
        suppressContentEditableWarning
        aria-hidden="true"
        style={{
          position: 'fixed',
          left: -9999,
          top: 0,
          width: 1,
          height: 1,
          overflow: 'hidden',
          opacity: 0,
        }}
      />
    </div>
  );
}

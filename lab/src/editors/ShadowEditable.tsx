import { useEffect, useRef } from 'react';

/** Plain contenteditable living inside an open shadow root (real-world pattern). */
export function ShadowEditable() {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    root.replaceChildren();

    const style = document.createElement('style');
    style.textContent = `
      .box {
        border: 1px solid #b9c0cc;
        border-radius: 6px;
        padding: 8px;
        min-height: 72px;
        font: 14px/1.4 system-ui, sans-serif;
        background: #fff;
      }
      .box p { margin: 0 0 6px; }
    `;
    const box = document.createElement('div');
    box.className = 'box';
    box.contentEditable = 'true';
    box.setAttribute('data-surface', 'shadow-ce');
    box.innerHTML = '<p>shadow first</p><p>shadow second</p>';
    root.append(style, box);
    return () => {
      root.replaceChildren();
    };
  }, []);

  return <div ref={hostRef} data-testid="shadow-editable-host" />;
}

import { useEffect, useRef } from 'react';

export function ShadowInput() {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      input {
        width: 100%; box-sizing: border-box; border: 1px solid #b9c0cc;
        border-radius: 6px; padding: 8px; font: inherit;
      }
    `;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = 'shadow text';
    input.dataset.surface = 'shadow-input';

    root.append(style, input);
    return () => root.replaceChildren();
  }, []);

  return <div ref={hostRef} className="shadow-host" data-testid="shadow-host" />;
}

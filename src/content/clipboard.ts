/**
 * Copy text to the OS clipboard synchronously from a keydown handler using a
 * temporary offscreen textarea + `execCommand('copy')`. Synchronous success is
 * important: `:wq` must only close the scratch buffer after the copy really
 * happened. The caller is responsible for restoring focus afterwards.
 */
export function copyTextSynchronously(text: string): boolean {
  const host = document.createElement('div');
  host.setAttribute('data-vib-clipboard', '');
  host.style.cssText =
    'all: initial; position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; overflow: hidden; opacity: 0; pointer-events: none;';
  const area = document.createElement('textarea');
  area.setAttribute('data-vib-clipboard', '');
  area.setAttribute('aria-hidden', 'true');
  area.setAttribute('tabindex', '-1');
  area.value = text;
  area.style.cssText = 'position: fixed; left: -9999px; top: 0; opacity: 0;';
  host.appendChild(area);
  const parent = document.body ?? document.documentElement;
  if (!parent) return false;
  parent.appendChild(host);

  let copied = false;
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, text.length);
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    host.remove();
  }
  return copied;
}

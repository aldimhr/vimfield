/** Shared shapes for the Google Docs hidden-iframe bridge (isolated <-> MAIN). */

export interface DocsKeySpec {
  key: string;
  code: string;
  keyCode: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

export interface DocsCopyResult {
  text: string;
  html: string;
  data: Record<string, string>;
}

export interface DocsPasteParams {
  text: string;
  html?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseDocsKeySpec(value: unknown): DocsKeySpec | null {
  if (!isRecord(value)) return null;
  const { key, code, keyCode } = value;
  if (typeof key !== 'string' || key.length === 0 || key.length > 32) return null;
  if (typeof code !== 'string' || code.length > 32) return null;
  if (typeof keyCode !== 'number' || !Number.isFinite(keyCode)) return null;
  return {
    key,
    code,
    keyCode: Math.max(0, Math.min(255, Math.trunc(keyCode))),
    shiftKey: value.shiftKey === true,
    ctrlKey: value.ctrlKey === true,
    altKey: value.altKey === true,
    metaKey: value.metaKey === true,
  };
}

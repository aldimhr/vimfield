import type { SurfaceAdapter } from './types.js';
import { ContentEditableAdapter } from './contenteditable.js';
import { InputTextareaAdapter } from './input-textarea.js';
import { LexicalAdapter } from './lexical.js';
import { MonacoAdapter } from './monaco.js';
import { ProseMirrorAdapter } from './prosemirror.js';
import { SlateAdapter } from './slate.js';
import { bridgeRequest } from './bridge.js';
import { detectFramework, isTextField, resolveEditableTarget } from '../content/field-utils.js';

/** Pick the best adapter for an element (or null when unsupported / T4). */
export function createAdapter(element: Element): SurfaceAdapter | null {
  const target = resolveEditableTarget(element);
  if (!target) return null;
  if (isTextField(target)) return new InputTextareaAdapter(target);
  if (!(target instanceof HTMLElement)) return null;

  const framework = detectFramework(target);
  switch (framework) {
    case 'monaco': {
      const probed = bridgeRequest<boolean>(target, 'monaco:probe');
      return probed === true ? new MonacoAdapter(target) : null;
    }
    case 'slate':
      return new SlateAdapter(target);
    case 'lexical':
      return new LexicalAdapter(target);
    case 'prosemirror':
      return new ProseMirrorAdapter(target);
    case 'codemirror':
      // CodeMirror reconciles DOM edits made through execCommand synchronously.
      return new ContentEditableAdapter(target);
    case 'draftjs':
      return null;
    default:
      return target.isContentEditable ? new ContentEditableAdapter(target) : null;
  }
}

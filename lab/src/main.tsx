import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { $getRoot, type LexicalEditor } from 'lexical';
import { Node as SlateNode } from 'slate';
import type { EditorView as ProseMirrorView } from 'prosemirror-view';
import type { EditorView as CodeMirrorView } from '@codemirror/view';
import type * as Monaco from 'monaco-editor';
import { ProseMirrorEditor } from './editors/ProseMirrorEditor';
import { LexicalEditor as LexicalEditorHost } from './editors/LexicalEditor';
import { SlateEditor } from './editors/SlateEditor';
import { CodeMirrorEditor } from './editors/CodeMirrorEditor';
import { MonacoEditor } from './editors/MonacoEditor';
import { DraftEditor } from './editors/DraftEditor';
import { ShadowInput } from './editors/ShadowInput';
import { ShadowEditable } from './editors/ShadowEditable';
import { HostileCanvas } from './editors/HostileCanvas';
import { buildContentMap } from '../../src/adapters/contenteditable-map.js';
import './styles.css';

export interface LabModel {
  getText: () => string;
}

declare global {
  interface Window {
    __lab: {
      models: Record<string, LabModel>;
      editors: Record<string, unknown>;
      ready: boolean;
      /** Model text for any supported lab surface (inputs, textareas, contenteditable). */
      textOf: (selector: string) => string | null;
    };
  }
}

window.__lab = {
  models: {},
  editors: {},
  ready: false,
  textOf: (selector: string) => {
    const element = document.querySelector(selector);
    if (!element) return null;
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      return element.value;
    }
    if (element instanceof HTMLElement) return buildContentMap(element).text;
    return null;
  },
};

function Surface({
  title,
  tier,
  children,
}: {
  title: string;
  tier: string;
  children: ReactNode;
}) {
  return (
    <section className="surface">
      <h2>
        <span>{title}</span>
        <span className="tier">{tier}</span>
      </h2>
      {children}
    </section>
  );
}

function ControlledInput() {
  const [value, setValue] = useState('react text');
  return (
    <>
      <input
        data-surface="input-react"
        type="text"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <div className="mirror">
        state: <output data-testid="react-state">{value}</output>
      </div>
    </>
  );
}

function Lab() {
  useEffect(() => {
    const pm = window.__lab.models.pm;
    const lexical = window.__lab.models.lexical;
    void pm;
    void lexical;
  }, []);

  return (
    <main>
      <h1>vi-binding-ext editor lab</h1>
      <p className="subtitle">
        Every surface the extension must eventually edit. Used by the Phase 0 write-back spike
        and later Playwright tests.
      </p>

      <div className="grid">
        <Surface title="input[type=text]" tier="T1">
          <input data-surface="input-text" type="text" defaultValue="hello world" />
        </Surface>

        <Surface title="input[type=password]" tier="T1">
          <input data-surface="input-password" type="password" defaultValue="secret pass" />
        </Surface>

        <Surface title="input[type=number]" tier="T1 (unsupported)">
          <input data-surface="input-number" type="number" defaultValue="12345" />
        </Surface>

        <Surface title="React controlled input" tier="T1 + MAIN world">
          <ControlledInput />
        </Surface>

        <Surface title="textarea (multiline)" tier="T1">
          <textarea
            data-surface="textarea-plain"
            defaultValue={'first line\nsecond line\nthird line'}
          />
        </Surface>

        <Surface title="textarea (soft-wrapped)" tier="T1">
          <textarea
            data-surface="textarea-wrapped"
            className="wrapped"
            defaultValue={
              'This is a long first line that wraps across several visual rows inside the narrow textarea so we can test line motions later.\nsecond logical line'
            }
          />
        </Surface>

        <Surface title="contenteditable" tier="T2">
          <div data-surface="ce-plain" contentEditable suppressContentEditableWarning>
            <p>first paragraph</p>
            <p>second paragraph</p>
          </div>
        </Surface>

        <Surface title="contenteditable=plaintext-only" tier="T2">
          <div data-surface="ce-plaintext" contentEditable="plaintext-only" suppressContentEditableWarning>
            first paragraph{'\n'}second paragraph
          </div>
        </Surface>

        <Surface title="ProseMirror" tier="T3">
          <ProseMirrorEditor
            onReady={(view: ProseMirrorView) => {
              window.__lab.editors.pm = view;
              window.__lab.models.pm = { getText: () => view.state.doc.textContent };
            }}
          />
        </Surface>

        <Surface title="Lexical (plain text)" tier="T3">
          <LexicalEditorHost
            onReady={(editor: LexicalEditor) => {
              window.__lab.editors.lexical = editor;
              window.__lab.models.lexical = {
                getText: () => editor.getEditorState().read(() => $getRoot().getTextContent()),
              };
            }}
          />
        </Surface>

        <Surface title="Slate" tier="T3">
          <SlateEditor
            onReady={(editor) => {
              window.__lab.editors.slate = editor;
              window.__lab.models.slate = {
                getText: () => editor.children.map((node) => SlateNode.string(node)).join('\n'),
              };
            }}
          />
        </Surface>

        <Surface title="CodeMirror 6" tier="T3">
          <CodeMirrorEditor
            onReady={(view: CodeMirrorView) => {
              window.__lab.editors.cm6 = view;
              window.__lab.models.cm6 = { getText: () => view.state.doc.toString() };
            }}
          />
        </Surface>

        <Surface title="Monaco" tier="T3">
          <MonacoEditor
            onReady={(editor: Monaco.editor.IStandaloneCodeEditor) => {
              window.__lab.editors.monaco = editor;
              window.__lab.models.monaco = { getText: () => editor.getValue() };
            }}
          />
        </Surface>

        <Surface title="Draft.js" tier="T3">
          <DraftEditor
            onReady={(getText) => {
              window.__lab.models.draft = { getText };
            }}
          />
        </Surface>

        <Surface title="Input inside shadow DOM" tier="T1 + shadow">
          <ShadowInput />
        </Surface>

        <Surface title="contenteditable inside shadow DOM" tier="T2 + shadow">
          <ShadowEditable />
        </Surface>

        <Surface title="Canvas editor (hostile / Docs-style)" tier="T4">
          <HostileCanvas />
        </Surface>

        <Surface title="Input inside iframe" tier="T1 + iframe">
          <iframe data-testid="lab-iframe" src="/iframe.html" title="lab iframe" />
        </Surface>

        <Surface title="ProseMirror inside iframe" tier="T3 + iframe">
          <iframe data-testid="lab-pm-iframe" src="/framework-frame.html" title="lab ProseMirror iframe" />
        </Surface>
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Lab />
  </StrictMode>,
);

// Mark ready after editors have mounted and registered their models.
window.addEventListener('load', () => {
  window.__lab.ready = true;
});

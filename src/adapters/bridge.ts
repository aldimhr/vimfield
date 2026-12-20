import {
  BRIDGE_EVENT,
  BRIDGE_RESPONSE_EVENT,
  type BridgeRequestDetail,
  type BridgeResponseDetail,
} from '../shared/dom-events.js';

let nextRequestId = 0;

/**
 * Synchronous request to the MAIN-world helper. Dispatches a namespaced
 * CustomEvent on `target`; the page helper handles it and synchronously
 * dispatches a response event carrying `{ id, ok, result }` back on the same
 * element. Returns undefined when no helper answered or the method failed.
 */
export function bridgeRequest<T>(
  target: Element,
  method: string,
  params?: Record<string, unknown>,
): T | undefined {
  if (!target.isConnected) return undefined;
  const id = ++nextRequestId;
  let response: BridgeResponseDetail | null = null;

  const onResponse = (event: Event): void => {
    const detail = (event as CustomEvent<BridgeResponseDetail>).detail;
    if (!detail || detail.id !== id) return;
    response = detail;
    event.stopImmediatePropagation();
  };

  target.addEventListener(BRIDGE_RESPONSE_EVENT, onResponse, true);
  try {
    const request = new CustomEvent<BridgeRequestDetail>(BRIDGE_EVENT, {
      bubbles: true,
      composed: true,
      cancelable: true,
      detail: { id, method, params },
    });
    const notPrevented = target.dispatchEvent(request);
    if (notPrevented || !response) return undefined;
    const answer = response as BridgeResponseDetail;
    if (!answer.ok) return undefined;
    return answer.result as T;
  } catch {
    return undefined;
  } finally {
    target.removeEventListener(BRIDGE_RESPONSE_EVENT, onResponse, true);
  }
}

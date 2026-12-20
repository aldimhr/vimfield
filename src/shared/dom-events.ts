/** Isolated <-> MAIN world event. Dispatched on the field element. */
export const REACT_SET_VALUE_EVENT = 'vi-binding-ext:react-set-value';

export interface ReactSetValueDetail {
  from: number;
  to: number;
  text: string;
}

/** Generic synchronous request/response bridge between the isolated and MAIN worlds. */
export const BRIDGE_EVENT = 'vi-binding-ext:bridge';
export const BRIDGE_RESPONSE_EVENT = 'vi-binding-ext:bridge-response';

export interface BridgeRequestDetail {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

export interface BridgeResponseDetail {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

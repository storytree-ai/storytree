import type { FeedbackAnchor, FeedbackBridge } from "../record/bridge.js";

export interface Shown {
  project?: string | undefined;
  selection?: string | undefined;
}

export interface Elements {
  composer: HTMLElement;
  button: HTMLButtonElement;
  chip: HTMLSelectElement;
  text: HTMLTextAreaElement;
  picture: HTMLInputElement;
  status: HTMLElement;
  send: HTMLButtonElement;
  retry: HTMLButtonElement;
  copy: HTMLButtonElement;
  picker: HTMLElement;
  outline: HTMLElement;
  label: HTMLElement;
  pointed: HTMLElement;
}

export interface State {
  token: string | undefined;
  crop: string | undefined;
  anchor: FeedbackAnchor | undefined;
  opening: boolean;
  sending: boolean;
}

export interface Context {
  document: Document;
  window: Window & typeof globalThis;
  bridge: FeedbackBridge;
  shown: () => Shown;
  host: HTMLElement;
  els: Elements;
  state: State;
}

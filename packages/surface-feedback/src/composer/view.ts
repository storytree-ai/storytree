import type { FeedbackBridge } from "../record/bridge.js";
import type { Context, Shown } from "./context.js";
import { buildHost } from "./markup.js";
import { cornerStyles } from "./styles.js";
import { wire } from "./wiring.js";

export type { Shown } from "./context.js";

export interface FeedbackCorner {
  stop(): void;
}

export function mountFeedbackCorner(document: Document, bridge: FeedbackBridge, options: { shown(): Shown }): FeedbackCorner {
  let stopped = false;
  let stopMounted: (() => void) | undefined;
  void bridge.feedbackSetup().then((setup) => {
    if (stopped || !setup.offered) return;
    stopMounted = mount(document, bridge, setup.surfaces, options.shown);
  }, () => {});
  return {
    stop() {
      stopped = true;
      stopMounted?.();
    },
  };
}

function mount(document: Document, bridge: FeedbackBridge, surfaces: readonly { id: string; name: string }[], shown: () => Shown): () => void {
  const window = document.defaultView!;
  const sheet = new window.CSSStyleSheet();
  sheet.replaceSync(cornerStyles);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const { host, els, repick, cancel } = buildHost(document, surfaces);
  document.body.append(host);
  const ctx: Context = {
    document,
    window,
    bridge,
    shown,
    host,
    els,
    state: { token: undefined, crop: undefined, anchor: undefined, opening: false, sending: false },
  };
  const unwire = wire(ctx, repick, cancel);
  return () => {
    unwire();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((candidate) => candidate !== sheet);
    host.remove();
  };
}

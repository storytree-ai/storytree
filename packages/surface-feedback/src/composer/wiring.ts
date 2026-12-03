import { cancelPick, close, open, place, ready, say, startPicking } from "./actions.js";
import type { Context } from "./context.js";
import { hover, pick } from "./pointing.js";
import { submit } from "./submit.js";

function keydown(ctx: Context): (event: KeyboardEvent) => void {
  const { els } = ctx;
  return (event) => {
    if (event.key === "Escape" && !els.picker.hidden) {
      event.stopImmediatePropagation();
      event.preventDefault();
      cancelPick(ctx);
      return;
    }
    if (event.key === "Escape" && !els.composer.hidden) {
      event.stopImmediatePropagation();
      event.preventDefault();
      close(ctx);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      if (!els.picker.hidden) return;
      if (els.composer.hidden) void open(ctx);
      else els.text.focus();
    }
  };
}

function wireControls(ctx: Context, repick: Element, cancel: Element): void {
  const { window, els, state } = ctx;
  const { button, picker, send, retry, copy, text, chip } = els;
  button.addEventListener("click", () => {
    if (state.opening) return;
    if (!picker.hidden) cancelPick(ctx);
    else if (els.composer.hidden) void open(ctx);
    else close(ctx);
  });
  repick.addEventListener("click", () => startPicking(ctx));
  picker.addEventListener("mousemove", (event) => { hover(ctx, event.clientX, event.clientY); });
  picker.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const target = hover(ctx, event.clientX, event.clientY);
    if (target !== undefined) void pick(ctx, target);
  });
  cancel.addEventListener("click", () => close(ctx));
  send.addEventListener("click", () => void submit(ctx));
  retry.addEventListener("click", () => void submit(ctx));
  copy.addEventListener("click", () => {
    void Promise.resolve().then(() => window.navigator.clipboard.writeText(text.value)).then(
      () => say(ctx, "Copied. Not sent yet: Retry, or paste it elsewhere."),
      () => { text.select(); say(ctx, "Could not copy: the text is selected, so copy it yourself.", true); },
    );
  });
  text.addEventListener("input", () => { if (!state.sending) say(ctx, ""); ready(ctx); });
  chip.addEventListener("change", () => ready(ctx));
}

export function wire(ctx: Context, repick: Element, cancel: Element): () => void {
  const { document, window } = ctx;
  wireControls(ctx, repick, cancel);
  const key = keydown(ctx);
  const onLayer = (): void => place(ctx);
  window.addEventListener("keydown", key, true);
  document.addEventListener("toggle", onLayer, true);
  document.addEventListener("close", onLayer, true);
  return () => {
    window.removeEventListener("keydown", key, true);
    document.removeEventListener("toggle", onLayer, true);
    document.removeEventListener("close", onLayer, true);
  };
}

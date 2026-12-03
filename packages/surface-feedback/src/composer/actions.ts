import type { Context } from "./context.js";

export function place({ document, host, els }: Context): void {
  if (!els.composer.hidden || !els.picker.hidden) return;
  const open = [...document.querySelectorAll<HTMLElement>(":popover-open, dialog[open]")].filter((layer) => !host.contains(layer));
  const into = open.at(-1) ?? document.body;
  if (host.parentElement !== into) into.append(host);
}

export function ready({ els, state }: Context): void {
  els.send.disabled = state.sending || els.text.value.trim() === "" || els.chip.value === "" || state.anchor === undefined;
}

export function say({ els }: Context, words: string, failed = false): void {
  els.status.textContent = words;
  els.status.toggleAttribute("data-failed", failed);
}

export function failedNow({ els }: Context, on: boolean): void {
  els.retry.hidden = !on;
  els.copy.hidden = !on;
  els.send.hidden = on;
}

export function startPicking({ els }: Context): void {
  els.composer.hidden = true;
  els.outline.hidden = true;
  els.picker.hidden = false;
  els.button.setAttribute("aria-expanded", "true");
}

export async function open(ctx: Context): Promise<void> {
  const { bridge, els, state } = ctx;
  if (state.opening || !els.composer.hidden || !els.picker.hidden) return;
  state.opening = true;
  try {
    state.token = await bridge.captureForFeedback().catch(() => undefined);
    place(ctx);
    startPicking(ctx);
  } finally {
    state.opening = false;
  }
}

export function cancelPick(ctx: Context): void {
  const { els, state } = ctx;
  els.picker.hidden = true;
  if (state.anchor !== undefined) {
    els.composer.hidden = false;
    els.text.focus();
    return;
  }
  els.button.setAttribute("aria-expanded", "false");
  place(ctx);
  els.button.focus();
}

export function close(ctx: Context): void {
  const { els, state } = ctx;
  if (els.composer.hidden) return;
  els.composer.hidden = true;
  state.anchor = undefined;
  els.button.setAttribute("aria-expanded", "false");
  place(ctx);
  els.button.focus();
}

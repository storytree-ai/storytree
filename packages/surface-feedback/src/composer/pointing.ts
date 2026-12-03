import { anchorOf, pickableAt, surfaceOf, type Pickable } from "../naming/anchor.js";
import { surfaceInFront } from "../naming/resolve.js";
import { failedNow, ready, say } from "./actions.js";
import type { Context } from "./context.js";

export function hover({ document, window, host, els }: Context, x: number, y: number): Pickable | undefined {
  const { outline, label } = els;
  const picked = pickableAt(document, x, y, host);
  const target = picked?.element;
  outline.hidden = picked === undefined;
  if (picked !== undefined && target !== undefined) {
    const box = picked.drawn?.box ?? target.getBoundingClientRect();
    Object.assign(outline.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
    outline.toggleAttribute("data-below", box.y < 24);
    outline.toggleAttribute("data-right", box.x + box.width / 2 > window.innerWidth / 2);
    const role = target.getAttribute("role");
    label.textContent = picked.drawn === undefined
      ? `${target.tagName.toLowerCase()}${role === null ? "" : ` · ${role}`} · ${Math.round(box.width)}×${Math.round(box.height)}`
      : `${picked.drawn.kind} · ${picked.drawn.name}`;
  }
  return picked;
}

export async function pick(ctx: Context, { element: target, drawn }: Pickable): Promise<void> {
  const { document, window, bridge, els, state } = ctx;
  state.opening = true;
  try {
    const anchor = anchorOf(target, drawn);
    state.anchor = anchor;
    const surface = surfaceOf(target) ?? surfaceInFront(document);
    els.picker.hidden = true;
    await new Promise((done) => window.requestAnimationFrame(() => window.requestAnimationFrame(done)));
    state.crop = state.token === undefined ? undefined : await bridge.captureForFeedback(anchor.box).catch(() => undefined);
    els.chip.value = surface ?? "";
    els.pointed.textContent = drawn === undefined ? `${anchor.tag}${anchor.name === undefined ? "" : ` “${anchor.name}”`}` : `${drawn.kind} “${drawn.name}”`;
    els.picture.checked = state.token !== undefined;
    els.picture.disabled = state.token === undefined;
    say(ctx, surface === undefined ? "Choose the surface this note is about." : "");
    failedNow(ctx, false);
    els.composer.hidden = false;
    ready(ctx);
    els.text.focus();
  } finally {
    state.opening = false;
  }
}

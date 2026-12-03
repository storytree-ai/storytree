import type { Elements } from "./context.js";

export function buildHost(document: Document, surfaces: readonly { id: string; name: string }[]): { host: HTMLElement; els: Elements; repick: Element; cancel: Element } {
  const host = document.createElement("div");
  host.className = "feedback-corner";
  host.innerHTML = `<section class="feedback-composer" data-corner-composer id="feedback-composer" role="dialog" aria-labelledby="feedback-title" hidden>
      <h2 id="feedback-title">Feedback on what you pointed at</h2>
      <p class="feedback-anchor"><span data-corner-anchor></span> <button type="button" data-corner-repick>Pick again</button></p>
      <label>On <select data-corner-surface><option value="">Choose the surface…</option></select></label>
      <label>What should change? <textarea data-corner-text></textarea></label>
      <label class="feedback-picture"><input type="checkbox" data-corner-picture> Attach pictures of the window and the element</label>
      <p class="feedback-status" data-corner-status role="status"></p>
      <div class="feedback-actions"><button type="button" data-corner-cancel>Cancel</button><button type="button" data-corner-copy hidden>Copy text</button><button type="button" data-corner-retry hidden>Retry</button><button type="button" data-corner-send>Send</button></div>
    </section>
    <div class="feedback-picker" data-corner-picker hidden><div class="feedback-outline" data-corner-outline hidden><span data-corner-label></span></div><p class="feedback-hint">Click what this note is about · Esc to cancel</p></div>
    <button type="button" class="feedback-button" data-corner-button aria-label="Feedback on this screen" title="Feedback on this screen (Ctrl+Shift+F)" aria-controls="feedback-composer" aria-expanded="false">
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3h11v7.5H7L4 13v-2.5H2.5z"/></svg>
    </button>`;
  const els: Elements = {
    composer: host.querySelector<HTMLElement>("[data-corner-composer]")!,
    button: host.querySelector<HTMLButtonElement>("[data-corner-button]")!,
    chip: host.querySelector<HTMLSelectElement>("[data-corner-surface]")!,
    text: host.querySelector<HTMLTextAreaElement>("[data-corner-text]")!,
    picture: host.querySelector<HTMLInputElement>("[data-corner-picture]")!,
    status: host.querySelector<HTMLElement>("[data-corner-status]")!,
    send: host.querySelector<HTMLButtonElement>("[data-corner-send]")!,
    retry: host.querySelector<HTMLButtonElement>("[data-corner-retry]")!,
    copy: host.querySelector<HTMLButtonElement>("[data-corner-copy]")!,
    picker: host.querySelector<HTMLElement>("[data-corner-picker]")!,
    outline: host.querySelector<HTMLElement>("[data-corner-outline]")!,
    label: host.querySelector<HTMLElement>("[data-corner-label]")!,
    pointed: host.querySelector<HTMLElement>("[data-corner-anchor]")!,
  };
  for (const surface of surfaces) {
    const option = document.createElement("option");
    option.value = surface.id;
    option.textContent = surface.name;
    els.chip.append(option);
  }
  return { host, els, repick: host.querySelector("[data-corner-repick]")!, cancel: host.querySelector("[data-corner-cancel]")! };
}

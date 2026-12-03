import { failedNow, ready, say } from "./actions.js";
import type { Context } from "./context.js";

export async function submit(ctx: Context): Promise<void> {
  const { window, bridge, shown, els, state } = ctx;
  const { text, chip, retry, picture } = els;
  const { anchor } = state;
  if (state.sending || text.value.trim() === "" || chip.value === "" || anchor === undefined) return;
  state.sending = true;
  ready(ctx);
  retry.disabled = true;
  say(ctx, "Sending…");
  const { project, selection } = shown();
  const note = {
    text: text.value.trim(),
    surface: chip.value,
    anchor,
    ...(project === undefined ? {} : { project }),
    ...(selection === undefined ? {} : { selection }),
    window: { width: window.innerWidth, height: window.innerHeight },
    theme: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" as const : "light" as const,
  };
  try {
    await bridge.sendFeedback(note, picture.checked ? state.token : undefined, picture.checked ? state.crop : undefined);
    text.value = "";
    failedNow(ctx, false);
    say(ctx, "Sent");
  } catch (error) {
    failedNow(ctx, true);
    say(ctx, `Not sent: ${error instanceof Error ? error.message : String(error)}`, true);
  } finally {
    state.sending = false;
    retry.disabled = false;
    ready(ctx);
  }
}

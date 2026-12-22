import { queueRun } from "../waits/waits.js";
import type { BoardLog } from "../agents/board-log.js";
import { boardView } from "../board/board.js";
import { windowOf } from "../board/closed-range.js";
import { readBoard, type BoardReads } from "../board/reads.js";
import { arcSmokeProblems, type ArcDrawn } from "../board/smoke.js";

export async function smokeArcSurface(page: { executeJavaScript(code: string): Promise<unknown> }, project: string, reads: BoardReads, log: () => Promise<BoardLog>): Promise<string[]> {
  const snapshot = await readBoard(project, reads);
  if (!snapshot.arcs.length) return [];
  const logged = await log();
  await page.executeJavaScript(`(() => {
    if (!document.querySelector('.arc-rail')) throw new Error('the arc surface is not mounted');
    return new Promise((resolve, reject) => {
      const end = Date.now() + 10000;
      const poll = () => {
        const surface = document.querySelector('.arc-rail');
        if (surface?.dataset.arcState === 'ready') return resolve(true);
        if (Date.now() > end) return reject(new Error(surface?.innerText || 'the arc surface did not answer'));
        setTimeout(poll, 20);
      };
      poll();
    });
  })()`);
  const problems: string[] = [];
  for (const scope of ["active", "parked", "closed"] as const) {
    const drawn = await page.executeJavaScript(`(() => {
      document.querySelector('[data-arc-scope="${scope}"]').click();
      const closed = [...document.querySelectorAll('[data-arc-queue][aria-expanded="false"]')].map(button => button.dataset.arcQueue);
      for (const id of closed) {
        [...document.querySelectorAll('[data-arc-queue]')].find(button => button.dataset.arcQueue === id)?.click();
      }
      return JSON.parse(document.body.dataset.drew).arcSurface;
    })()`) as ArcDrawn;
    const today = windowOf({ preset: "today" }, Date.now());
    const shown = scope !== "closed" ? snapshot : { ...snapshot, arcs: snapshot.arcs.filter(({ closed }) => closed !== undefined && closed >= today.from && closed < today.to) };
    const board = boardView(shown, logged, new Date(), scope);
    const rows = new Set(board.queues.map(({ arc }) => arc.id));
    const chips = new Set(board.queues.flatMap((queue) => queueRun(queue).chips.map(({ id }) => id)));
    const visible = { ...board, lanes: board.lanes.filter(({ id }) => rows.has(id) || chips.has(id))
      .map((lane) => rows.has(lane.id) ? lane : { ...lane, bars: [] }) };
    problems.push(...arcSmokeProblems(visible, drawn));
  }
  await page.executeJavaScript(`document.querySelector('[data-arc-scope="active"]').click()`);
  return problems;
}

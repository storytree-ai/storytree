import { ciTimesLines, type UsageGauge } from "./lines.js";
import type { CiTimesReading } from "./reading.js";

export const READ_EVERY_MS = 60 * 1000;

const STYLES = `
.ci-times { box-sizing: border-box; width: 100%; margin: 0; padding: 0; border-top: 1px solid #2b3330; background: #12171a; color: #8d9693;
  font: 11px/1.6 ui-monospace, "Cascadia Mono", Consolas, monospace; user-select: none; }
.ci-times[hidden] { display: none; }
.ci-times-bar + .ci-times-bar { border-top: 1px solid #1f2629; }
.ci-times-bar > summary { display: flex; align-items: center; gap: 8px; padding: 5px 12px; background: #171d20; color: #a9b3af; font-weight: 600; cursor: pointer; list-style: none; }
.ci-times-bar > summary::-webkit-details-marker { display: none; }
.ci-times-bar > summary::before { content: "\\25B8"; display: inline-block; width: 1em; color: #8d9693; }
.ci-times-bar[open] > summary::before { content: "\\25BE"; }
.ci-times-bar > summary:hover { color: #eceae3; background: #1b2225; }
.ci-times-bar > summary:focus-visible { outline: 2px solid #a9b3af; outline-offset: -2px; }
.ci-times-bar[open] > summary { padding-bottom: 4px; }
.ci-times-item { display: block; min-width: 0; padding: 0 12px 0 32px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ci-times-bar > .ci-times-item:last-child, .ci-times-bar > .ci-times-row:last-child { padding-bottom: 6px; }
.ci-times-row { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 8px; align-items: start; min-width: 0; padding: 0 12px 0 32px; }
.ci-times-label { color: #a9b3af; white-space: nowrap; }
.ci-times-values { display: block; min-width: 0; }
.ci-times-values > .ci-times-item { padding: 0; }
.ci-times-spark { letter-spacing: 1px; color: #a9b3af; }
.ci-times-spark-before { opacity: .45; }
.ci-times-gauge { width: 34px; height: 5px; margin-left: 6px; vertical-align: middle; }
.ci-times-track { fill: #2b3330; }
.ci-times-fill { fill: #8d9693; }
`;

const escape = (text: string) => text.replace(/[&<>"]/g, (one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[one]!);

function gauge({ engine, name, percent }: UsageGauge): string {
  const shown = Math.min(100, Math.max(0, percent));
  const bar = `<svg class="ci-times-gauge" viewBox="0 0 100 5" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="ci-times-track" width="100" height="5"/><rect class="ci-times-fill" width="${Number(shown.toFixed(1))}" height="5"/></svg>`;
  return `<span class="ci-times-item" data-ci-times="usage" data-engine="${engine}" role="meter" aria-label="${escape(name)}" aria-valuenow="${Math.round(shown)}" aria-valuemin="0" aria-valuemax="100" aria-valuetext="${Math.round(shown)}% used">${escape(name)}${bar}</span>`;
}

export type CiBar = "ci" | "friction" | "usage";

const BAR_NAMES: Readonly<Record<CiBar, string>> = { ci: "CI", friction: "Friction", usage: "Usage" };

export function renderCiTimes(reading: CiTimesReading, now = new Date(), closed: ReadonlySet<CiBar> = new Set()): string {
  const lines = ciTimesLines(reading, now);
  const item = (kind: string, text: string | undefined) => (text === undefined ? "" : `<span class="ci-times-item" data-ci-times="${kind}">${escape(text)}</span>`);
  const spark = `<span class="ci-times-spark" aria-hidden="true"><span class="ci-times-spark-before">${escape(lines.spark.before)}</span>${escape(lines.spark.week)}</span>`;
  const bar = (name: CiBar, figures: string) => `<details class="ci-times-bar" data-ci-bar="${name}"${closed.has(name) ? "" : " open"}><summary>${BAR_NAMES[name]}</summary>${figures}</details>`;
  return [
    bar("ci", `<div class="ci-times-row" data-ci-times="merge-row"><span class="ci-times-label">To merge</span><span class="ci-times-values"><span class="ci-times-item" data-ci-times="to-merge">${escape(lines.toMerge)} ${spark}</span>${item("legs", lines.legs)}${item("cycles", lines.cycles)}${item("code-reviews", lines.codeReviews)}${item("test-reviews", lines.testReviews)}</span></div>`),
    lines.friction === undefined ? "" : bar("friction", item("friction", lines.friction)),
    lines.gauges.length === 0 ? "" : bar("usage", lines.gauges.map(gauge).join("")),
  ].join("");
}

export interface CiTimesHost {
  hidden: boolean | string;
  innerHTML: string;
  title: string;
  addEventListener(type: "toggle", listener: (event: { target: unknown }) => void, capture: boolean): void;
  readonly ownerDocument: {
    adoptedStyleSheets: Sheet[];
    readonly defaultView: { CSSStyleSheet: new () => Sheet } | null;
  };
}

interface Sheet {
  replaceSync(text: string): void;
}

export function mountCiTimes(host: CiTimesHost, { read, everyMs = READ_EVERY_MS, now = () => new Date() }: { read(): Promise<CiTimesReading | undefined>; everyMs?: number; now?: () => Date }): { stop(): void } {
  const document = host.ownerDocument;
  const sheet = new document.defaultView!.CSSStyleSheet();
  sheet.replaceSync(STYLES);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  host.hidden = true;
  const closed = new Set<CiBar>();
  host.addEventListener("toggle", ({ target }) => {
    const { dataset, open } = target as { dataset?: { ciBar?: string }; open?: boolean };
    const name = dataset?.ciBar;
    if (name === undefined || !(name in BAR_NAMES)) return;
    if (open) closed.delete(name as CiBar);
    else closed.add(name as CiBar);
  }, true);
  let stopped = false;
  let drawn = "";
  const draw = async () => {
    const reading = await read().catch(() => null);
    if (stopped || reading === null) return;
    host.hidden = reading === undefined;
    const markup = reading === undefined ? "" : renderCiTimes(reading, now(), closed);
    if (markup !== drawn) host.innerHTML = markup;
    drawn = markup;
    host.title = reading === undefined ? "" : ciTimesLines(reading, now()).detail;
  };
  void draw();
  const timer = setInterval(() => void draw(), everyMs);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((one) => one !== sheet);
    },
  };
}

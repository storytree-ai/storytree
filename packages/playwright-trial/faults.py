import re, subprocess, sys, os, json, time
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
CSS="packages/map-renderer/src/map/styles.css"; PANEL="packages/map-renderer/src/story-panel/story-panel.ts"
CANVAS="packages/forest-world/src/planet/PlanetWorldCanvas.tsx"; LAND="packages/map-renderer/src/map/territory-land.ts"; COAST="packages/forest-world/src/layout/island-surface.ts"
MAIN="apps/desktop/src/door/main.ts"; WIN="apps/desktop/src/main/page-window.ts"; PAGE="apps/desktop/src/door/page.ts"
FAULTS = {
 "L1": ("layout", CSS, ".panel-contracts .panel-contract-said {\n  flex: 1;\n}", ".panel-contracts .panel-contract-said {\n}", r"end where a wrapping title's do|two icons ends there too"),
 "L2": ("layout", CSS, ".panel-contracts .panel-contract-said {\n  flex: 1;\n}", ".panel-contracts .panel-contract-said {\n  flex: 1; white-space: nowrap; overflow: hidden;\n}", r"the long title wraps"),
 "L3": ("layout", CSS, ".panel-marks {\n  display: inline-flex;\n  gap: 0.25rem;\n  margin-left: 0.4rem;", ".panel-marks {\n  display: inline-flex;\n  gap: 0.25rem;\n  margin-left: -3rem;", r"icons sit after the title"),
 "L4": ("layout", PANEL, '<span class="panel-marks">${icons}</span>', '${contract.acceptance === undefined ? `<span class="panel-marks">${icons}</span>` : ""}', r"null \(reading 'getBoundingClientRect'\)"),
 "M1": ("map", CANVAS, "{scene.islands.map(island => {", "{scene.islands.slice(0, 1).map(island => {", r"both islands are drawn"),
 "M2": ("map", LAND, 'healthy: { colour: "#97C459"', 'healthy: { colour: "#C45997"', r"healthy land is green"),
 "M3": ("map", CANVAS, "orthographicZoomFor(radius * framing,", "orthographicZoomFor(radius * framing * 0.25,", r"inside the window"),
 "P1": ("picture", COAST, "    line.name = `island-coast:${index}`;\n    group.add(line);", "    line.name = `island-coast:${index}`;", r""),
 "P2": ("picture", CSS, ".panel-marks {\n  display: inline-flex;", ".planet-nameplate { display: none !important; }\n.panel-marks {\n  display: inline-flex;", r""),
 "P3": ("picture", LAND, 'healthy: { colour: "#97C459", opacity: 0.8 }', 'healthy: { colour: "#97C459", opacity: 0.7 }', r""),
 "A1": ("app", PAGE, None, "throw new Error('TrialFault page');\n", r"TrialFault|waitForFunction: Timeout"),
 "A2": ("app", MAIN, 'async function run(): Promise<void> {\n', 'async function run(): Promise<void> {\n  setTimeout(() => { throw new Error("TrialFault main"); }, 0);\n', r"TrialFault"),
 "A3": ("app", WIN, "if (!window.isDestroyed()) window.show();", "if (!window.isDestroyed()) void 0;", r"one window, shown|firstWindow"),
 "A4": ("app", MAIN, "      treesRead.set(name, tree);\n      return tree;", "      treesRead.set(name, tree);\n      return { ...tree, stories: [] };", r"waitForFunction: Timeout"),
}
def run(names, out, arms=("T","L","R"), display=90):
    for name in names:
        case, file, old, new, reason = FAULTS[name]
        full = os.path.join(ROOT, file); kept = open(full, encoding="utf8", newline="").read(); eol = "\r\n" if "\r\n" in kept else "\n"
        text = kept.replace("\r\n", "\n")
        if old is None:
            last = [m.end() for m in re.finditer(r"^(?:import|\} from) [^\n]*;\n", text, re.M)][-1]; text = text[:last] + new + text[last:]
        else:
            assert text.count(old) == 1, (name, text.count(old)); text = text.replace(old, new)
        try:
            open(full, "w", encoding="utf8", newline="").write(text.replace("\n", eol))
            if case == "app": subprocess.run("pnpm --filter @storytree/desktop build", shell=True, cwd=ROOT, check=True, capture_output=True)
            cases = ["map", "picture"] if case == "picture" else [case]
            jobs = []
            for c in cases:
                for i, arm in enumerate(arms if c != "picture" else ["R"]):
                    log = os.path.join(out, f"{name}-{c}-{arm}.log"); f = open(log, "w")
                    env = {**os.environ, "TRIAL_DISPLAY": str(display + i * 3), "TRIAL_OUT": os.path.join(out, f"res-{name}-{c}-{arm}")}
                    jobs.append((c, arm, log, subprocess.Popen([os.environ.get('TRIAL_BASH','bash'), "packages/playwright-trial/run.sh", arm, c], cwd=ROOT, stdout=f, stderr=f, env=env)))
            for c, arm, log, p in jobs:
                code = p.wait(timeout=150); said = open(log, encoding="utf8", errors="replace").read()
                print(json.dumps({"fault": name, "case": c, "arm": arm, "failed": code != 0, "reason": bool(reason and re.search(reason, said))}), flush=True)
        finally:
            open(full, "w", encoding="utf8", newline="").write(kept)
    if any(FAULTS[n][0] == "app" for n in names): subprocess.run("pnpm --filter @storytree/desktop build", shell=True, cwd=ROOT, check=True, capture_output=True)
if __name__ == "__main__":
    os.makedirs(sys.argv[1], exist_ok=True); run(sys.argv[2].split(","), sys.argv[1], display=int(os.environ.get("TRIAL_DISPLAY", "90")))

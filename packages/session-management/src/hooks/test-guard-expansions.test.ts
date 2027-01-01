import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { literally, refused, shell } from "./testing/test-guard-shell.js";

function unreadWrites(main: string, away: string): [string, RegExp][] {
  const asWritten = (command: string, ...written: string[]): [string, RegExp] => [command, new RegExp(`${literally(path.join(main, ...written))} is code`)];
  return [
    asWritten("echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}"; D=src; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D=src; D="${away}"; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("for D in src; do echo x > $D/cart.ts; done", "$D", "cart.ts"),
    asWritten(`D="${away}"; for D in src; do echo x > $D/cart.ts; done`, "$D", "cart.ts"),
    asWritten(`D="${away}"; echo src | read -r D; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$(pwd) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten('D="$(git rev-parse --show-toplevel)" && echo x > $D/cart.ts', "$D", "cart.ts"),
    asWritten("D=`pwd` && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}"; D=$(pwd); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$ELSEWHERE/x && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}" true; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten('args="/tmp/a src/cart.ts"; touch $args', "$args"),
    asWritten(`args="${away}/*"; touch $args`, "$args"),
    asWritten(`D="${away}"; echo x > '$D/cart.ts'`, "$D", "cart.ts"),
    asWritten(`D="${away}"; echo x > \\$D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; echo x > "\\$D/cart.ts"`, "$D", "cart.ts"),
    asWritten(`D="${away}"; sh -c 'echo x > $D/cart.ts'`, "$D", "cart.ts"),
    asWritten(`D="${away}"; D+=/sub; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`(D="${away}"); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; (D=src); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; D=$(mktemp -d 2>/dev/null); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$(mktemp -d >/dev/null) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d >/dev/null)/sub && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d &>/dev/null)/sub && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d 2>&1)/sub && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D=$(mktemp -d 2>"${away}/err.log")/sub && echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$(mktemp -d 2>/dev/null || echo src) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d | cat)/sub && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d -q)/sub && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(pwd)/sub && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d)/$ELSEWHERE && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d)/$(pwd) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`if true; then D="${away}"; echo x > $D/cart.ts; fi`, "$D", "cart.ts"),
    asWritten(`if false; then :; else D="${away}"; echo x > $D/cart.ts; fi`, "$D", "cart.ts"),
    asWritten(`{ D="${away}"; echo x > $D/cart.ts; }`, "$D", "cart.ts"),
    asWritten(`for f in a b; do if true; then D="${away}"; fi; done; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`for f in a b; do D="${away}" true; echo x > $D/cart.ts; done`, "$D", "cart.ts"),
    asWritten(`D="${away}"; for f in a b; do D=src; done; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$(mktemp -d | cat) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}"; D=$(mktemp -d | cat); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=$(mktemp -d -t x-XXXXXX) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d --tmpdir) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d --tmpdir=src) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d --suffix=.ts) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("D=$(mktemp -d -q) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten("TMPDIR=src; D=$(mktemp -d); echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`export TMPDIR="${away}"; D=$(mktemp -d); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten('D=$(mktemp -d -p "$BASE") && echo x > $D/cart.ts', "$D", "cart.ts"),
    asWritten("D=$(mktemp -d -p) && echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D=$(mktemp -d "${away}/a-XXXXXX" "${away}/b-XXXXXX") && echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; . ./env.sh; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; source ./env.sh; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; eval "$(cat env.sh)"; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten("D=(src); echo x > $D/cart.ts", "$D", "cart.ts"),
    asWritten(`D="${away}"; if true; then . ./env.sh; fi; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; { source ./env.sh; }; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; y=$(D=src); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; y=\`D=src\`; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; : $(D=src); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; : \`D=src\`; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; echo x > ${away}/$(D=src).log; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; echo x > ${away}/\`D=src\`.log; echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; : $(echo $(D=src)); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; : $(echo \`D=src\`); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; y=$( (:); D=src ); echo x > $D/cart.ts`, "$D", "cart.ts"),
    asWritten(`D="${away}"; y=\` (:); D=src \`; echo x > $D/cart.ts`, "$D", "cart.ts"),
  ];
}

test("3.86 · The test guard reads a variable in a test writer's shell write as the value the same command gave it: a write landing outside every checkout or on test code goes through, one landing on code is refused naming the resolved path, and a variable it cannot read is judged by the path as written", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    const away = outside.replaceAll("\\", "/");

    const through = [
      "D=$(mktemp -d /tmp/x-XXXXXX) && echo x > $D/initdb.log",
      "D=$(mktemp -d /tmp/x-XXXXXX)\ncat > $D/run.mjs <<'EOF'\nexport {};\nEOF",
      'D="$(mktemp -d)" && echo x > "${D}/initdb.log"',
      "D=$(mktemp -d); touch ${D}/run.mjs",
      `out="${away}" && echo x > $out/notes.md`,
      `export out="${away}" && echo x > "$out/notes.md"`,
      `base="${away}"; log=$base/initdb.log; echo x > "$log"`,
      `d="${away}/with space"; echo x > "$d/notes.md"`,
      "f=src/cart.test.ts && sed -i s/a/b/ $f",
      'D=$(mktemp -d /tmp/x-XXXXXX) && cd "$D" && echo x > run.mjs',
      "sh -c 'D=$(mktemp -d); echo x > $D/run.mjs'",
      `D="${away}"; echo x > "$D"_notes.md`,
      `. ./env.sh; D="${away}"; echo x > $D/cart.ts`,
      `D="${away}"; y=$( (:); D="${away}" ); echo x > $D/cart.ts`,
      `D="${away}"; y=\` (:); D="${away}" \`; echo x > $D/cart.ts`,
      "D=$(mktemp -d)/a.log; echo x > $D",
      'D=$(mktemp -d)/a.log && pnpm test > "$D" 2>&1',
      'D="$(mktemp -d)/sub" && echo x > $D/cart.ts',
      'D="$(mktemp -d)"/sub && echo x > $D/cart.ts',
      "n=run; D=$(mktemp -d /tmp/x-XXXXXX)/${n}-logs && echo x > $D/cart.ts",
      "D=$(mktemp -d 2>/dev/null) && echo x > $D/cart.ts",
      "D=$(mktemp -d 2> /dev/null); echo x > $D/cart.ts",
      'D="$(mktemp -d /tmp/x-XXXXXX 2>/dev/null)" && echo x > $D/cart.ts',
      "D=$(mktemp -d 2>/dev/null)/a.log && echo x > $D",
      "for f in a b; do D=$(mktemp -d); echo x > $D/cart.ts; done",
      `for f in a b; do D="${away}"; echo x > $D/cart.ts; done`,
      "while read f; do D=$(mktemp -d); echo x > $D/cart.ts; done",
      `until false; do D="${away}"; echo x > $D/cart.ts; done`,
    ];

    const code = new RegExp(`${literally(path.join(main, "src", "cart.ts"))} is code`);
    const madeInMain = new RegExp(`${literally(main + path.sep)}[^$]*run\\.mjs is code`);
    const madeInSrc = new RegExp(`${literally(path.join(main, "src") + path.sep)}[^$]*run\\.mjs is code`);
    const madeThen = (...tail: string[]) => new RegExp(`${literally(path.join(main, "src") + path.sep)}[^$]+${literally(path.sep + path.join(...tail))} is code`);
    const resolved: [string, RegExp][] = [
      ["D=$(mktemp -d -p src)/a.log && echo x > $D", madeThen("a.log")],
      ["D=$(mktemp -d -p src)/sub && echo x > $D/cart.ts", madeThen("sub", "cart.ts")],
      ['D="$(mktemp -d src/h-XXXXXX)/sub" && echo x > $D/cart.ts', madeThen("sub", "cart.ts")],
      ['D="$(mktemp -d -p src)"/sub && echo x > $D/cart.ts', madeThen("sub", "cart.ts")],
      ["n=run; D=$(mktemp -d -p src)/${n}-logs && echo x > $D/cart.ts", madeThen("run-logs", "cart.ts")],
      ["D=$(mktemp -d -p src 2>/dev/null) && echo x > $D/run.mjs", madeInSrc],
      ["D=$(mktemp -d src/h-XXXXXX 2> /dev/null) && echo x > $D/run.mjs", madeInSrc],
      ["D=$(mktemp -d -p src 2>/dev/null)/sub && echo x > $D/cart.ts", madeThen("sub", "cart.ts")],
      ["for f in a b; do D=src; echo x > $D/cart.ts; done", code],
      ["for f in a b; do D=$(mktemp -d -p src); echo x > $D/run.mjs; done", madeInSrc],
      ["while read f; do D=src; echo x > $D/cart.ts; done", code],
      ["until false; do D=src; echo x > $D/cart.ts; done", code],
      ["f=src/cart.ts && echo x > $f", code],
      ['a=src; b=$a/cart.ts; touch "$b"', code],
      ["d=src && cd $d && echo x > cart.ts", code],
      ["D=$(mktemp -d scratch-XXXXXX) && echo x > $D/run.mjs", madeInMain],
      ["D=$(mktemp -d src/h-XXXXXX) && echo x > $D/run.mjs", madeInSrc],
      ['D="$(mktemp -d -p src)" && echo x > $D/run.mjs', madeInSrc],
      [`D=src/cart; D_x="${away}"; echo x > "$D"_x.ts`, new RegExp(`${literally(path.join(main, "src", "cart_x.ts"))} is code`)],
    ];

    const wrong: string[] = [];
    for (const harness of ["claude-code", "codex"] as const) {
      for (const command of through) {
        const answer = await shell(harness, "test-writer", command, main);
        if (answer !== undefined) wrong.push(`${harness}: ${command} should go through, but: ${refused(answer)}`);
      }
      for (const [command, expected] of [...resolved, ...unreadWrites(main, away)]) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        if (!expected.test(reason)) wrong.push(`${harness}: ${command} should be refused matching ${expected.source}, but: ${reason}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});

function nameUnreadThrough(away: string): string[] {
  const out = `d="${away}"`;
  return [
    "d=/tmp/st-logs\nfor p in one two; do\n  pg_ctl -D $d/$p start > $d/$p.log 2>&1\ndone",
    `${out}; for p in one two; do echo x >> "$d/\${p}.log"; done`,
    `for p in one two; do echo x 2> "${away}/$p.err"; done`,
    `${out}; echo x > "$d/$p.log"`,
    `${out}; printf 'a\\n' | while read p; do echo x > "$d/$p.log"; done`,
    'D=$(mktemp -d /tmp/x-XXXXXX); for p in one two; do echo x > "$D/$p.log"; done',
    `${out}; n=run; echo x > "$d/$n-$p.log"`,
    `cd "${away}" && for p in one two; do echo x > $p.log; done`,
    `${out}; for p in one two; do echo x | tee "$d/$p.log"; done`,
    `${out}; for p in one two; do echo x | tee -a src/cart.test.ts "$d/$p.log"; done`,
    `${out}; for p in one two; do :; touch $d/$p.log; done`,
    `${out}; for p in one two; do :; sed -i s/a/b/ "$d/$p.conf"; done`,
    `${out}; for p in one two; do :; perl -i -pe s/a/b/ "$d/$p.conf"; done`,
    `${out}; for p in one two; do :; cp src/cart.ts "$d/$p.log"; done`,
    `${out}; for p in one two; do :; mv "$d/$p.tmp" "$d/$p.log"; done`,
    `${out}; for p in one two; do :; install -m 644 src/cart.ts "$d/$p.log"; done`,
    'd=tests; for p in one two; do echo x > "$d/$p.log"; done',
    'd=tests; for p in one two; do echo x | tee "$d/$p.log"; done',
    "L=$(mktemp -d); for f in a/b c/d; do pnpm test $f > $L/${f##*/}.log 2>&1; done",
    `${out}; for f in a b; do echo x > "$d/\${f##*/}.log"; done`,
    `echo x > "${away}/\${f##*/}"`,
    `${out}; f=src/cart.ts; echo x > "$d/\${f##*/}.log"`,
    `${out}; f="a b"; echo x > "$d/\${f##*/}.log"`,
    `${out}; for f in a b; do echo x | tee "$d/\${f##*/}.log"; done`,
    `${out}; for f in a b; do touch $d/\${f##*/}.log; done`,
    "d=tests; for f in a b; do echo x > $d/${f##*/}.log; done",
  ];
}

function nameUnreadRefused(main: string, away: string, peer: string): [string, RegExp][] {
  const out = `d="${away}"`;
  const lane = path.resolve(peer);
  const resolved = (command: string, ...at: string[]): [string, RegExp] => [command, new RegExp(`${literally(path.join(...at))} is code`)];
  const inSrc = (command: string, name = "$p.log"): [string, RegExp] => resolved(command, main, "src", name);
  const asWritten = (command: string, ...written: string[]): [string, RegExp] => resolved(command, main, ...written);
  const each = (body: string) => `d=src; for p in one two; do ${body}; done`;
  return [
    inSrc(each('echo x > "$d/$p.log"')),
    inSrc(each("echo x >> $d/${p}.log"), "${p}.log"),
    inSrc('d=src; echo x > "$d/$p.log"'),
    inSrc("d=src; printf 'a\\n' | while read p; do echo x > \"$d/$p.log\"; done"),
    inSrc('for p in one two; do echo x > "src/$p.log"; done'),
    inSrc('d=src; n=run; echo x > "$d/$n-$p.log"', "run-$p.log"),
    inSrc('d=src; n=run; echo x > "$d/$p-$n.log"', "$p-run.log"),
    inSrc(each('echo x | tee "$d/$p.log"')),
    inSrc(each(':; touch "$d/$p.log"')),
    inSrc(each(':; sed -i s/a/b/ "$d/$p.log"')),
    inSrc(each(':; perl -i -pe s/a/b/ "$d/$p.log"')),
    inSrc(each(':; cp a.test.ts "$d/$p.log"')),
    inSrc(each(':; mv a.test.ts "$d/$p.log"')),
    inSrc(each(':; install -m 644 a.test.ts "$d/$p.log"')),
    resolved(`d="${peer}/src"; for p in one two; do echo x > "$d/$p.log"; done`, lane, "src", "$p.log"),
    resolved(`d="${peer}/src"; for p in one two; do echo x | tee "$d/$p.log"; done`, lane, "src", "$p.log"),
    inSrc('cd src && for p in one two; do echo x > $p.log; done'),
    asWritten("for p in one two; do echo x > $p.log; done", "$p.log"),

    asWritten(`${out}; for p in one two; do echo x > "$d/$p/run.log"; done`, "$d", "$p", "run.log"),
    asWritten(`${out}; for p in one two; do echo x | tee "$d/run-$p/$p.log"; done`, "$d", "run-$p", "$p.log"),
    asWritten(`${out}; echo x > "$q/$p.log"`, "$q", "$p.log"),
    asWritten('for p in one two; do echo x > "src/$p/run.log"; done', "src", "$p", "run.log"),
    asWritten(`${out}; e="$d/$p"; echo x > "$e/run.log"`, "$e", "run.log"),
    asWritten(`${out}; for p in one two; do :; cd "$d/$p" && echo x > run.mjs; done`, "$d", "$p", "run.mjs"),
    asWritten(`${out}; for p in one two; do :; cp -t "$d/$p" src/cart.ts; done`, "$d", "$p", "cart.ts"),
    asWritten(`${out}; for p in one two; do :; mv --target-directory="$d/$p" src/cart.ts; done`, "$d", "$p", "cart.ts"),
    asWritten(`d="${away}/with space"; for p in one two; do echo x > $d/$p.log; done`, "$d", "$p.log"),
    asWritten(`d="${away}/*"; for p in one two; do :; touch $d/$p.log; done`, "$d", "$p.log"),
    asWritten(`${out}; n="a b"; touch $d/$n`, "$d", "$n"),
    asWritten(`${out}; n="*.log"; touch $d/$n`, "$d", "$n"),
    asWritten(`${out}; n="a b"; for p in one two; do :; touch $d/$n-$p; done`, "$d", "$n-$p"),
    asWritten(`${out}; for p in one two; do echo x > "$d/\${p%.ts}.log"; done`, "$d", "${p%.ts}.log"),
    inSrc("d=src; for f in a b; do echo x > $d/${f##*/}.log; done", "${f}.log"),
    inSrc('for f in a b; do echo x > "src/${f##*/}.log"; done', "${f}.log"),
    inSrc('f=a/cart.test.ts; echo x > "src/${f##*/}"', "${f}"),
    inSrc("f=a/b; echo x > src/${f##*/}.log", "${f}.log"),
    inSrc('f="a b"; echo x > "src/${f##*/}.log"', "${f}.log"),
    inSrc("cd src && echo x > ${f##*/}.log", "${f}.log"),
    inSrc('d=src; echo x | tee "$d/${f##*/}.log"', "${f}.log"),
    inSrc("d=src; touch $d/${f##*/}.log", "${f}.log"),
    asWritten(`${out}; echo x > "$d/\${f##*/}/run.log"`, "$d", "${f##*/}", "run.log"),
    asWritten(`${out}; echo x > $d/\${f##*/}/run.log`, "$d", "${f##*/}", "run.log"),
    asWritten(`${out}; cd "$d/\${f##*/}" && echo x > run.mjs`, "$d", "${f##*/}", "run.mjs"),
    asWritten(`${out}; f="a b"; echo x > $d/\${f##*/}.log`, "$d", "${f##*/}.log"),
    asWritten(`${out}; f="*.log"; touch $d/\${f##*/}`, "$d", "${f##*/}"),
    asWritten(`${out}; echo x > "$d/\${f#*/}.log"`, "$d", "${f#*/}.log"),
    asWritten(`${out}; echo x > "$d/\${f##*.}.log"`, "$d", "${f##*.}.log"),
    asWritten(`${out}; echo x > "$d/\${f##*//}.log"`, "$d", "${f##*//}.log"),
    asWritten(`${out}; echo x > "$d/\${f%%/*}.log"`, "$d", "${f%%/*}.log"),
    asWritten(`${out}; echo x > "$d/\${f:-a/b}.log"`, "$d", "${f:-a/b}.log"),
    asWritten("echo x > 'src/${f##*/}.log'", "src", "${f##*/}.log"),
  ];
}

test("3.87 · The test guard judges a test writer's shell write by its folder when only the file name holds a variable it cannot read or a ${f##*/}: outside every checkout or in a tests folder it goes through, in a code folder of a checkout or worktree it is refused naming the resolved folder and the name as written, ${f##*/} shown as ${f}, and a folder it cannot read or any other ${f…} operator is judged by the path as written", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const lane = path.join(dir, "lane");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    git(main, "commit", "-q", "--allow-empty", "-m", "start");
    git(main, "worktree", "add", "-q", "-b", "lane", lane);
    const away = outside.replaceAll("\\", "/");
    const peer = lane.replaceAll("\\", "/");

    const wrong: string[] = [];
    for (const harness of ["claude-code", "codex"] as const) {
      for (const command of nameUnreadThrough(away)) {
        const answer = await shell(harness, "test-writer", command, main);
        if (answer !== undefined) wrong.push(`${harness}: ${command} should go through, but: ${refused(answer)}`);
      }
      for (const [command, expected] of nameUnreadRefused(main, away, peer)) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        if (!expected.test(reason)) wrong.push(`${harness}: ${command} should be refused matching ${expected.source}, but: ${reason}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});

function unsetNamed(away: string): [string, string[], string, string?][] {
  return [
    ["echo x > $L/a.log", ["$L", "a.log"], "L"],
    ['echo x > "${L}/a.log"', ["${L}", "a.log"], "L"],
    ["echo x > $L", ["$L"], "L"],
    ["L=$(mktemp -d) pnpm test > $L/a.log 2>&1", ["$L", "a.log"], "L"],
    [`echo x > $L/a.log; L="${away}"`, ["$L", "a.log"], "L"],
    ["echo x > src/$L/a.ts", ["src", "$L", "a.ts"], "L"],
    [`d="${away}"; echo x > "$d/$q/run.log"`, ["$d", "$q", "run.log"], "q", "d"],
    ["cd $L && echo x > a.log", ["$L", "a.log"], "L"],
    ["echo x | tee $L/a.log", ["$L", "a.log"], "L"],
    ["touch $L/a.log", ["$L", "a.log"], "L"],
    ["sh -c 'echo x > $L/a.log'", ["$L", "a.log"], "L"],
    ["for f in a b; do echo x > $L/${f##*/}.log; done", ["$L", "${f##*/}.log"], "L"],
    ["echo x > $p.log", ["$p.log"], "p"],
    ["echo x > $a/$b/run.log", ["$a", "$b", "run.log"], "a b"],
    ["cp src/cart.ts $L/", ["$L", "cart.ts"], "L"],
    ["echo x > $L/a.log; source ./env.sh", ["$L", "a.log"], "L"],
    ["(. ./env.sh); echo x > $L/a.log", ["$L", "a.log"], "L"],
    ["sh -c '. ./env.sh'; echo x > $L/a.log", ["$L", "a.log"], "L"],
    ["y=$(echo x > $L/a.log)", ["$L", "a.log"], "L"],
    ["cd $L && y=$(echo x > a.log)", ["$L", "a.log"], "L"],
    ["cd $L && sh -c 'echo x > a.log'", ["$L", "a.log"], "L"],
    ["cd $L && cd sub && echo x > a.log", ["$L", "sub", "a.log"], "L"],
    ["cd $L && cp src/cart.ts ./", ["$L", "cart.ts"], "L"],
    ["for f in a b; do touch $L/a.log; done", ["$L", "a.log"], "L"],
    ["L=src touch $L/a.log", ["$L", "a.log"], "L"],
    ["sh -c 'echo x > $L/a.log' L=a", ["$L", "a.log"], "L"],
    ["echo x > src/$L-logs/a.ts", ["src", "$L-logs", "a.ts"], "L"],
    ["echo x > $LOG/$L.log", ["$LOG", "$L.log"], "LOG", "L"],
    ["echo x > $L/${f##*/}.log", ["$L", "${f##*/}.log"], "L", "f"],
  ];
}

function nothingUnsetNamed(main: string, away: string): [string, string[]][] {
  const repository = main.replaceAll("\\", "/");
  return [
    ["echo x > src/cart.ts", ["src", "cart.ts"]],
    ["echo x > src/$p.log", ["src", "$p.log"]],
    ['d=src; echo x > "$d/${p}.log"', ["src", "${p}.log"]],
    ["echo x > src/${f##*/}.log", ["src", "${f}.log"]],
    ["cd src && echo x > $L", ["src", "$L"]],
    ["L=$(pwd); echo x > $L/a.log", ["$L", "a.log"]],
    ["L=$(mktemp -d -q); echo x > $L/a.log", ["$L", "a.log"]],
    ["for L in src; do echo x > $L/a.log; done", ["$L", "a.log"]],
    ["read -r L; echo x > $L/a.log", ["$L", "a.log"]],
    ["L=a; L=b; echo x > $L/a.log", ["$L", "a.log"]],
    ["(L=src); echo x > $L/a.log", ["$L", "a.log"]],
    ["L=src; . ./env.sh; echo x > $L/a.log", ["$L", "a.log"]],
    ["echo x > '$L/a.log'", ["$L", "a.log"]],
    ["echo x > \\$L/a.log", ["$L", "a.log"]],
    ['echo x > "\\$L/a.log"', ["$L", "a.log"]],
    [`d="${away}"; echo x > "$d/\${p%.ts}.log"`, ["$d", "${p%.ts}.log"]],
    ["echo x > $(pwd)/src/cart.ts", ["$(pwd)", "src", "cart.ts"]],
    ["echo x > src/cart.ts; echo x > $L/a.log", ["src", "cart.ts"]],
    ["export L=$(mktemp -d); sh -c 'echo x > $L/a.log'", ["$L", "a.log"]],
    ["L=$(mktemp -d); sh -c 'echo x > $L/a.log'", ["$L", "a.log"]],
    ["source ./env.sh; echo x > $L/a.log", ["$L", "a.log"]],
    [". ./env.sh; echo x > $L/a.log", ["$L", "a.log"]],
    ['eval "$(cat env.sh)"; echo x > $L/a.log', ["$L", "a.log"]],
    ["source ./env.sh; sh -c 'echo x > $L/a.log'", ["$L", "a.log"]],
    ["source ./env.sh; y=$(echo x > $L/a.log)", ["$L", "a.log"]],
    ["source ./env.sh; touch $L/a.log", ["$L", "a.log"]],
    ["L=a sh -c 'echo x > $L/a.log'", ["$L", "a.log"]],
    ["L=$(pwd); touch $L/a.log", ["$L", "a.log"]],
    [`cd $L && echo x > '${repository}/src/$L/a.ts'`, ["src", "$L", "a.ts"]],
    ["(cd $L); echo x > 'src/$L/a.ts'", ["src", "$L", "a.ts"]],
  ];
}

test("3.93 · The test guard's refusal of a test writer's shell write, when the refused path starts with a variable the command had not set or holds one before its last slash, names that variable, says this command has not set it, and says to set it in an earlier step of the same command or write the path out; any other refusal, one for a variable the command set before the sh -c that reads it or read after a source, . or eval included, carries no such line", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    const away = outside.replaceAll("\\", "/");
    const usual = (full: string) => `The test writer edits only test code: ${full} is code. Hand it to the builder agent: say what the code must do, and stop.`;

    const wrong: string[] = [];
    for (const harness of ["claude-code", "codex"] as const) {
      const variable = (name: string) => new RegExp(`\\$\\{?${name}(?!\\w)`);
      for (const [command, written, names, unnamed] of unsetNamed(away)) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        const full = path.join(main, ...written);
        const added = reason.replace(full, "");
        const named = names.split(" ").map(variable);
        const them = named.length === 1 ? "it" : "them";
        const says = [...named, /this command has not set/i, new RegExp(`set ${them} in an earlier step of the same command`, "i"), /write the path out/i];
        if (!reason.includes(`${full} is code.`) || says.some((each) => !each.test(added))) wrong.push(`${harness}: ${command} should be refused saying this command has not set ${names}, but: ${reason}`);
        if (unnamed !== undefined && variable(unnamed).test(added)) wrong.push(`${harness}: ${command} should not name $${unnamed}, but: ${reason}`);
      }
      const added: string[] = [];
      for (const written of [["$L", "a.log"], ["$L", "$L", "a.log"]]) {
        const answer = await shell(harness, "test-writer", `echo x > ${written.join("/")}`, main);
        added.push((answer === undefined ? "it went through" : refused(answer)).replace(path.join(main, ...written), ""));
      }
      if (added[0] !== added[1]) wrong.push(`${harness}: a variable the path holds twice should be named once (${added[0]}), but: ${added[1]}`);
      for (const [command, written] of nothingUnsetNamed(main, away)) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        const expected = usual(path.join(main, ...written));
        if (reason !== expected) wrong.push(`${harness}: ${command} should be refused with no line about an unset variable (${expected}), but: ${reason}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});

function substitutionThrough(away: string): string[] {
  const out = `d="${away}"`;
  return [
    'L=$(mktemp -d); for f in a b; do pnpm test $f > "$L/$(basename $f).log" 2>&1; done',
    "L=$(mktemp -d); for f in a b; do pnpm test $f > $L/$(basename $f).log 2>&1; done",
    `${out}; echo x > "$d/$(date +%s).log"`,
    `${out}; echo x > $d/$(date +%s).log`,
    `${out}; echo x > "$d/\`date +%s\`.log"`,
    `${out}; echo x > $d/\`date +%s\`.log`,
    `${out}; echo x > "$d/$(basename "$(dirname "a b/c d")").log"`,
    `${out}; echo x > $d/$(basename "my file/a b.sh").log`,
    `${out}; echo x >> "$d/$(echo ')/x' | tr / _).log"`,
    `${out}; echo x > $d/$(cat ../names/x).log`,
    `${out}; echo x > "$d/$(date)-$(hostname).log"`,
    `${out}; for p in one two; do echo x > "$d/$p-$(basename a/b).log"; done`,
    `${out}; for p in one two; do echo x > $d/$(date)-$p.log; done`,
    `echo x 2> "${away}/$(date).err"`,
    `cd "${away}" && echo x > $(date +%s).log`,
    'echo x > "src/$(date +%s).test.ts"',
    "echo x > src/$(date +%s).test.ts",
    "echo x > src/`date +%s`.test.ts",
    'echo x > "tests/$(basename src/a).ts"',
    "d=tests; echo x > $d/$(cat ../x).log",
    "sh -c 'd=tests; echo x > $d/$(date).log'",
    `${out}; echo x | tee $d/$(date).log`,
    `${out}; touch "$d/$(date).log"`,
    `${out}; sed -i s/a/b/ $d/$(date).conf`,
    `${out}; perl -i -pe s/a/b/ "$d/$(ls a | head -1).conf"`,
    `${out}; cp src/cart.ts $d/$(date).log`,
    `${out}; mv "$d/x.tmp" "$d/$(date).log"`,
    `${out}; install -m 644 src/cart.ts $d/$(date).log`,
  ];
}

function substitutionRefused(main: string, away: string, peer: string): [string, RegExp][] {
  const out = `d="${away}"`;
  const lane = path.resolve(peer);
  const resolved = (command: string, ...at: string[]): [string, RegExp] => [command, new RegExp(`${literally(path.join(...at))} is code`)];
  const inSrc = (command: string, name = "$(…).log"): [string, RegExp] => resolved(command, main, "src", name);
  const asWritten = (command: string, ...written: string[]): [string, RegExp] => resolved(command, main, ...written);
  const inner = (command: string): [string, RegExp] => resolved(command, main, "src", "cart.ts");
  const interpreter = (command: string, name: string): [string, RegExp] => [command, new RegExp(`this ${name} one-liner writes a file.*\\bEdit or Write\\b.*\\bbuilder\\b`)];
  const nodeWrite = `node -e 'require("fs").writeFileSync("src/a.test.ts","")'`;
  const pythonWrite = `python3 -c "open('x.py','w').write('')"`;
  return [
    inSrc('d=src; echo x > "$d/$(date +%s).log"'),
    inSrc("d=src; echo x > $d/$(date +%s).log"),
    inSrc('d=src; echo x >> "$d/`date +%s`.log"'),
    inSrc("d=src; echo x > $d/`date +%s`.log"),
    inSrc('echo x > "src/$(basename a/b).log"'),
    inSrc("echo x > src/$(basename a/b).log"),
    inSrc("echo x > src/`basename a/b`.log"),
    inSrc('echo x > "src/$(basename "$(dirname "a b/c d")").log"'),
    inSrc('echo x > src/$(basename "my file/a b.sh").log'),
    inSrc(`echo x > "src/$(echo ')/x' | tr / _).log"`),
    inSrc('echo x > "src/$(cat x/tests/name)"', "$(…)"),
    inSrc('echo x > "src/$(basename a.test.ts)"', "$(…)"),
    inSrc("echo x > src/$(basename a/cart.test.ts)", "$(…)"),
    inSrc('echo x > "src/$(cat x/../../../y).ts"', "$(…).ts"),
    inSrc("echo x > src/$(cat x/../../../y).ts", "$(…).ts"),
    inSrc('echo x > "src/$(date)-`hostname`.log"', "$(…)-$(…).log"),
    inSrc('d=src; for p in one two; do echo x > "$d/$p-$(basename a/b).log"; done', "$p-$(…).log"),
    inSrc("d=src; for p in one two; do echo x > $d/$(date)-$p.log; done", "$(…)-$p.log"),
    inSrc('d=src; n=run; echo x > "$d/$n-$(date).log"', "run-$(…).log"),
    inSrc("cd src && echo x > $(date +%s).log"),
    inSrc('cd src && echo x > "$(date +%s).log"'),
    inSrc("sh -c 'd=src; echo x > \"$d/$(date).log\"'"),
    resolved(`d="${peer}/src"; echo x > "$d/$(date).log"`, lane, "src", "$(…).log"),
    asWritten('echo x > "$(date +%s).log"', "$(…).log"),
    asWritten("touch $(date).log", "$(…).log"),

    inSrc('d=src; echo x | tee "$d/$(date).log"'),
    inSrc("d=src; echo x | tee -a src/cart.test.ts $d/$(date).log"),
    inSrc("d=src; touch $d/$(date).log"),
    inSrc("d=src; sed -i s/a/b/ $d/$(date).log"),
    inSrc('d=src; perl -i -pe s/a/b/ "$d/$(date).log"'),
    inSrc("d=src; cp a.test.ts $d/$(date).log"),
    inSrc("d=src; mv a.test.ts $d/$(date).log"),
    inSrc("d=src; install -m 644 a.test.ts $d/$(date).log"),
    inSrc('cp -t src "x/$(basename a/cart.test.ts)"', "$(…)"),
    inSrc("cp -t src x/$(basename a/b).log"),
    inSrc('cp -t src "$(pwd)/$(basename a/cart.test.ts)"', "$(…)"),

    asWritten(`${out}; echo x > "$d/$(date)/run.log"`, "$d", "$(date)", "run.log"),
    asWritten(`${out}; echo x > $d/$(date)/run.log`, "$d", "$(date)", "run.log"),
    asWritten(`${out}; echo x > "$d/\`date\`/run.log"`, "$d", "`date`", "run.log"),
    asWritten(`${out}; echo x > $d/\`date\`/run.log`, "$d", "`date`", "run.log"),
    asWritten(`${out}; echo x | tee $d/run-$(date)/x.log`, "$d", "run-$(date)", "x.log"),
    asWritten('echo x > "$(pwd)/src/cart.ts"', "$(pwd)", "src", "cart.ts"),
    asWritten("echo x > $(pwd)/src/cart.ts", "$(pwd)", "src", "cart.ts"),
    asWritten(`${out}; cd "$d/$(date)" && echo x > run.mjs`, "$d", "$(date)", "run.mjs"),
    asWritten(`${out}; cd $d/$(date) && echo x > run.mjs`, "$d", "$(date)", "run.mjs"),
    asWritten(`${out}; echo x > "$d/$(date.log"`, "$d", "$(date.log"),
    asWritten(`${out}; echo x > "$d/\`date.log"`, "$d", "`date.log"),
    asWritten(`${out}; echo x > $d/\`date.log`, "$d", "`date.log"),
    [`${out}; echo x > $d/$(date.log`, new RegExp(`${literally(path.join(main, "$d", "$"))}(\\(date\\.log)? is code`)],
    asWritten(`${out}; echo x > '$d/$(date).log'`, "$d", "$(date).log"),

    inner(`${out}; echo x > $d/$(touch src/cart.ts).log`),
    inner(`${out}; echo x > $d/$(cd src && touch cart.ts; date).log`),
    inner(`f=src/cart.ts; echo x > ${away}/$(touch $f).log`),
    inner(`${out}; echo x > $d/$(echo $(echo y > src/cart.ts)).log`),
    inner(`${out}; echo x > $d/\`touch src/cart.ts\`.log`),
    inner(`${out}; echo x > $d/\`echo y > src/cart.ts; date\`.log`),
    inner("L=$(tee src/cart.ts < a.txt)"),
    interpreter(`x=$(${nodeWrite})`, "node"),
    interpreter(`x=\`${pythonWrite}\``, "python3"),
    interpreter(`echo $(${pythonWrite})`, "python3"),
    interpreter(`${out}; echo x > $d/$(${nodeWrite}).log`, "node"),
    interpreter(`${out}; echo x > $d/\`${pythonWrite}\`.log`, "python3"),
    asWritten(`${out}; echo x > $d/$(cd tests && date).log; echo x > helper.ts`, "helper.ts"),
  ];
}

test("3.92 · The test guard judges a test writer's shell write by its folder when only the file name holds a command substitution: outside every checkout or in a tests folder it goes through, in a code folder of a checkout or worktree it is refused naming the resolved folder and the name with each substitution as $(…), a substitution's own text neither moves the folder nor makes the file test code, one before the last slash, in a cd or never closed leaves the path judged as written, and a write made inside a bare substitution is judged as its own", async () => {
  await withTempDir(async (dir) => {
    const main = path.join(dir, "main");
    const lane = path.join(dir, "lane");
    const outside = path.join(dir, "storytree-lanes");
    mkdirSync(main);
    mkdirSync(outside);
    git(main, "init", "-q", "-b", "main");
    git(main, "commit", "-q", "--allow-empty", "-m", "start");
    git(main, "worktree", "add", "-q", "-b", "lane", lane);
    const away = outside.replaceAll("\\", "/");
    const peer = lane.replaceAll("\\", "/");

    const wrong: string[] = [];
    for (const harness of ["claude-code", "codex"] as const) {
      for (const command of substitutionThrough(away)) {
        const answer = await shell(harness, "test-writer", command, main);
        if (answer !== undefined) wrong.push(`${harness}: ${command} should go through, but: ${refused(answer)}`);
      }
      for (const [command, expected] of substitutionRefused(main, away, peer)) {
        const answer = await shell(harness, "test-writer", command, main);
        const reason = answer === undefined ? "it went through" : refused(answer);
        if (!expected.test(reason)) wrong.push(`${harness}: ${command} should be refused matching ${expected.source}, but: ${reason}`);
      }
    }
    assert.deepEqual(wrong, []);
  });
});

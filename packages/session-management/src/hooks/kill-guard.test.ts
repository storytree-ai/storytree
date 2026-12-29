import assert from "node:assert/strict";
import { test } from "node:test";
import { killsFromSearch } from "./shell-guard.js";

const LEADS = ["A=1", "env A=1", "timeout 5", "/usr/bin/timeout -k 2 5", "nohup", "sudo -u me", "nice -n 5", "exec", "command", "stdbuf -oL", "setsid", "ionice -c 3", "LC_ALL=C timeout 5"];

const AROUND: ((command: string) => string)[] = [
  (command) => `if true; then ${command}; fi`,
  (command) => `if ${command}; then :; fi`,
  (command) => `if false; then :; else ${command}; fi`,
  (command) => `for i in 1; do ${command}; done`,
  (command) => `while ${command}; do break; done`,
  (command) => `until ${command}; do break; done`,
  (command) => `! ${command}`,
  (command) => `time ${command}`,
  (command) => `{ ${command}; }`,
];

function led(marked: string): string[] {
  const bare = marked.replace("@", "");
  return [...LEADS.map((lead) => marked.replace("@", () => `${lead} `)), ...AROUND.map((around) => around(bare))];
}

function letThrough(commands: readonly string[]): string[] {
  return commands.filter((command) => !killsFromSearch(command));
}

test("3.59 · a search piped into kill, and pkill -f, are refused behind any shell keyword, NAME=value word or wrapper command before the search, the kill or the pkill", () => {
  const marked = [
    "@pgrep -f gate | xargs kill",
    "pgrep -f gate | @xargs -r kill -9",
    "@ps aux | grep vitest | awk '{print $2}' | xargs kill",
    "ps aux | grep vitest | awk '{print $2}' | @xargs kill",
    "@pkill -f gate",
    "echo stopping\n@pkill -9 -f gate",
  ];
  assert.deepEqual(letThrough(marked.flatMap(led)), []);
});

test("3.59 · kill given a search as $(…) or backticks, bare or inside double quotes, is refused behind any shell keyword, NAME=value word or wrapper command before the kill or before the search", () => {
  const substitutions: ((search: string) => string)[] = [
    (search) => `$(${search})`,
    (search) => `\`${search}\``,
    (search) => `"$(${search})"`,
    (search) => `"\`${search}\`"`,
  ];
  const commands = substitutions.flatMap((given) => [
    ...led(`@kill -9 ${given("pgrep -f gate")}`),
    ...LEADS.map((lead) => `kill ${given(`${lead} pgrep -f gate`)}`),
    `kill ${given("! pgrep -f gate")}`,
    `kill ${given("if true; then timeout 5 pgrep -f gate; fi")}`,
  ]);
  const inside = [
    "kill $(timeout 5 ps aux | grep vitest | awk '{print $2}')",
    'echo "$(timeout 5 pgrep -f gate | xargs kill)"',
    'echo "$(pgrep -f gate | env A=1 xargs kill)"',
    'echo "$(timeout 5 pkill -f gate)"',
    'echo "`env A=1 pkill -f gate`"',
    "echo $(nohup pkill -f gate)",
  ];
  assert.deepEqual(letThrough([...commands, ...inside]), []);
});

const BODIES = [
  "pkill -f gate",
  "pgrep -f gate | xargs kill",
  "kill $(pgrep -f gate)",
  "timeout 5 pkill -f gate",
  "if true; then pkill -f gate; fi",
  "A=1 pgrep -f gate | xargs kill",
  "pgrep -f gate | env A=1 xargs kill",
  "nohup kill $(timeout 5 pgrep -f gate)",
];

test("3.59 · a here-document's body that a shell reads is refused when it kills from a search: given to a shell, piped to one, or written by cat and run by a shell, source or . later in the same command", () => {
  const documents: ((body: string) => string)[] = [
    (body) => `bash <<EOF\n${body}\nEOF`,
    (body) => `bash <<'EOF'\necho stopping\n${body}\nEOF\necho done`,
    (body) => `cat <<'EOF' | bash\n${body}\nEOF`,
    (body) => `doas bash <<'EOF'\n${body}\nEOF`,
    (body) => `/bin/bash <<'EOF'\n${body}\nEOF`,
    (body) => `/usr/bin/zsh <<'EOF'\n${body}\nEOF`,
    (body) => `dash <<'EOF'\n${body}\nEOF`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\nbash stop.sh`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\nchmod +x stop.sh && sh stop.sh`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\nsource stop.sh`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\n. ./stop.sh`,
    (body) => `eval "$(cat <<'EOF'\n${body}\nEOF\n)"`,
  ];
  assert.deepEqual(letThrough(documents.flatMap((document) => BODIES.map(document))), []);
});

test("3.59 · a kill from a search stays refused behind a wrapper the reader does not know, and across redirections, line breaks, groups, substitutions and here-strings", () => {
  assert.deepEqual(letThrough([
    "doas kill $(pgrep -f gate)",
    'doas kill "$(pgrep -f gate)"',
    "flock /tmp/gate.lock kill `pgrep -f gate`",
    "pgrep -f gate | xargs doas kill",
    "pgrep -f gate | xargs -r flock /tmp/gate.lock kill -9",
    "pgrep -f gate 2>/dev/null | xargs kill",
    "ps aux 2>&1 | grep vitest | awk '{print $2}' | xargs kill",
    "ps -ef | grep -f - <<EOF | awk '{print $2}' | xargs kill\nvitest\nEOF",
    "pgrep -f gate |\n  xargs kill",
    "pgrep -f gate | bash -c 'sort -u' | xargs kill",
    "(pgrep -f gate) | xargs kill",
    "echo $(pgrep -f gate) | xargs kill",
    'echo "$(pgrep -f gate)" | xargs kill',
    'echo "$(pgrep -f gate | xargs kill)"',
    'xargs kill <<< "$(pgrep -f gate)"',
    "kill -9 2>/dev/null $(pgrep -f gate)",
    "kill $(cat app.pid) $(pgrep -f gate)",
    "kill -- -$(pgrep -o -f gate)",
    "kill $(\n  pgrep -f gate\n)",
    "pkill -u me -9 -f gate",
    "pkill gate -f",
    "cat <<'EOF' > notes.txt\nstopping\nEOF\npkill -f gate",
    "git commit -m \"$(cat <<'EOF'\nstop\nEOF\n)\" && pkill -f gate",
    "cat <<EOF > notes.txt\nstopping\nEOF\npgrep -f gate | xargs kill",
  ]), []);
});

test("3.59 · a command that kills nothing a search found goes ahead: a kill of a process id already read, pkill without -f, a search feeding no kill, and the words quoted or given to echo", () => {
  const commands = [
    "kill 4242",
    "timeout 5 kill 4242",
    "kill $PID",
    'kill "$(cat app.pid)"',
    "timeout 5 kill $(cat app.pid)",
    "if kill -0 $PID; then kill $PID; fi",
    "pkill gate",
    "timeout 5 pkill -x node",
    "env A=1 pkill -F app.pid",
    "command -v pkill -f",
    "echo pkill -f gate",
    "echo timeout 5 pkill -f gate",
    "echo 'timeout 5 pkill -f gate'",
    'git commit -m "env A=1 pkill -f gate"',
    "echo 'ps aux | xargs kill'",
    'echo "ps aux | xargs kill"',
    'echo "$(date): ps aux | xargs kill"',
    "kill '$(pgrep -f gate)'",
    "kill '`pgrep -f gate`'",
    "ps aux | grep node",
    "timeout 5 pgrep -f gate | wc -l",
    "if pgrep -f gate; then echo up; fi",
    "echo $(pgrep -f gate)",
    'pid="$(pgrep -f gate)"; echo "$pid"',
    "pgrep -f gate; kill 4242",
    "timeout 5 pgrep -f gate & kill 4242",
    "pgrep -f gate && echo 4242 | xargs kill",
    "pgrep -f gate\necho 4242 | xargs kill",
    "pgrep -f gate | wc -l; cat app.pid | xargs kill",
    "kill $(cat app.pid); pgrep -f gate",
    "/bin/kill $(cat app.pid)",
    "/bin/kill 4242; pgrep -f gate",
    "xargs kill < <(cat app.pid)",
    "xargs echo < <(pgrep -f gate)",
    "grep 4242 < <(pgrep -f gate); echo 4242 | xargs kill",
    "diff <(pgrep -f gate) <(pgrep -f web)",
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

test("3.59 · a substitution after a backslash inside double quotes is plain words, so a kill given it goes ahead", () => {
  assert.deepEqual([String.raw`kill "\$(pgrep -f gate)"`, "kill \"\\`pgrep -f gate\\`\""].filter(killsFromSearch), []);
});

const KILLS = ["pkill -f gate", "pgrep -f gate | xargs kill", "kill $(pgrep -f gate)"];

function scripted(shell: string): string[] {
  return ["", "sudo ", "env ", "env A=1 ", "timeout 5 ", "sudo -u me "].flatMap((wrapper) =>
    ["'", '"'].flatMap((quote) =>
      ["", "echo stopping; ", "cd /tmp && ", "echo stopping\n"].flatMap((separator) =>
        KILLS.map((kill) => `${wrapper}${shell} ${quote}${separator}${kill}${quote}`),
      ),
    ),
  );
}

test("3.59 · eval's words, joined and read as a command, are refused when they kill from a search: quoted or not, with or without a separator before the kill, bare or behind a wrapper", () => {
  const joined = [
    "eval pkill -f gate",
    "eval kill '$(pgrep -f gate)'",
    "eval 'pgrep -f gate |' 'xargs kill'",
    'eval "echo stopping;" pkill -f gate',
    "if true; then eval pkill -f gate; fi",
  ];
  assert.deepEqual(letThrough([...scripted("eval"), ...joined]), []);
});

test("3.59 · a zsh, dash or ksh -c script is refused when it kills from a search: single or double quoted, with or without a separator before the kill, bare or behind a wrapper", () => {
  const flagged = ["/bin/zsh -c 'pkill -f gate'", "zsh -lc 'pgrep -f gate | xargs kill'", "/usr/bin/dash -e -c 'kill $(pgrep -f gate)'"];
  assert.deepEqual(letThrough([...["zsh -c", "dash -c", "ksh -c"].flatMap(scripted), ...flagged]), []);
});

test("3.59 · eval and a zsh, dash or ksh -c script that kill nothing a search found go ahead, and a search inside one is not carried into the commands after it", () => {
  const harmless = ["kill 4242", "echo stopping; kill $(cat app.pid)", "pkill gate", "ps aux | grep node", "pgrep -f gate | wc -l", "pgrep -f gate; kill 4242"];
  const commands = [
    ...["eval", "zsh -c", "dash -c", "ksh -c", "sudo zsh -c", "env A=1 eval"].flatMap((shell) => ["'", '"'].flatMap((quote) => harmless.map((script) => `${shell} ${quote}${script}${quote}`))),
    'eval "$(ssh-agent -s)"',
    'eval "$(ssh-agent -s)"; kill 4242',
    "eval echo pkill -f gate",
    `zsh -c 'echo "pkill -f gate"'`,
    "echo eval 'pkill -f gate'",
    "echo zsh -c 'pkill -f gate'",
    "zsh stop.zsh",
    "eval 'pgrep -f gate'; echo 4242 | xargs kill",
    "zsh -c 'pgrep -f gate'; echo 4242 | xargs kill",
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

test("3.59 · a kill named by its path and given a search as $(…) or backticks, bare or inside double quotes, is refused", () => {
  const named = ["/bin/kill", "/usr/bin/kill -9", "sudo /bin/kill", "env A=1 /usr/bin/kill -TERM"];
  const searches = ["$(pgrep -f gate)", '"$(pgrep -f gate)"', "`pgrep -f gate`", '"`pgrep -f gate`"', "$(ps aux | grep vitest | awk '{print $2}')", "$(timeout 5 pgrep -f gate)"];
  const commands = [
    ...named.flatMap((kill) => searches.map((search) => `${kill} ${search}`)),
    "if true; then /bin/kill $(pgrep -f gate); fi",
    'xargs /bin/kill <<< "$(pgrep -f gate)"',
  ];
  assert.deepEqual(letThrough(commands), []);
});

test("3.59 · xargs kill reading a process substitution of a search is refused, behind any keyword, NAME=value word or wrapper before the kill or before the search", () => {
  const commands = [
    "xargs kill < <(pgrep -f gate)",
    ...led("@xargs -r kill -9 < <(pgrep -f gate)"),
    ...LEADS.map((lead) => `xargs kill < <(${lead} pgrep -f gate)`),
    "xargs kill < <(ps aux | grep vitest | awk '{print $2}')",
    "xargs -I{} kill {} < <(pgrep -f gate)",
    "xargs /bin/kill < <(pgrep -f gate)",
    "xargs -a <(pgrep -f gate) kill",
  ];
  assert.deepEqual(letThrough(commands), []);
});

const NAMING = 'The guard refuses `pkill -f gate` and a "hard stop" of the agent\'s run.\n\nBefore this; pkill -f gate ended the agent; kill $(pgrep -f gate) did too; pgrep -f gate | xargs kill as well.';

test("3.59 · a here-document no shell reads goes ahead when its delimiter is quoted: a commit message or pull request body naming the commands, and a file written by cat or tee", () => {
  const documents: ((body: string) => string)[] = [
    (body) => `git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`,
    (body) => `git add . && git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`,
    (body) => `gh pr create --title guard --body "$(cat <<'EOF'\n${body}\nEOF\n)"`,
    (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF`,
    (body) => `cat <<-'EOF' > stop.sh\n\t${body}\n\tEOF`,
    (body) => `cat > notes.md <<"EOF"\n${body}\nEOF`,
    (body) => `cat <<\\EOF > notes.md\n${body}\nEOF`,
    (body) => `tee -a notes.md <<'EOF'\n${body}\nEOF\necho written`,
  ];
  const bodies = [NAMING, "stopped `pkill -f gate`", "stopped $(pkill -f gate)", ...BODIES];
  assert.deepEqual(documents.flatMap((document) => bodies.map(document)).filter(killsFromSearch), []);
});

test("3.59 · a here-document with an unquoted delimiter and no shell to read it goes ahead on its plain lines, and on a substitution escaped with a backslash", () => {
  const documents: ((body: string) => string)[] = [
    (body) => `cat <<EOF > stop.sh\n${body}\nEOF`,
    (body) => `cat <<-EOF > stop.sh\n\t${body}\n\tEOF`,
    (body) => `tee notes.txt <<EOF\n${body}\nEOF`,
    (body) => `git commit -m "$(cat <<EOF\n${body}\nEOF\n)"`,
  ];
  const bodies = [
    ...BODIES,
    "Stop it by its record; pkill -f gate would end the agent",
    "\\$(pkill -f gate)",
    "\\`pkill -f gate\\`",
    "\\$(pgrep -f gate | xargs kill)",
    "run \\$(kill \\$(pgrep -f gate)) later",
  ];
  assert.deepEqual(documents.flatMap((document) => bodies.map(document)).filter(killsFromSearch), []);
});

test("3.59 · a live $(…) or backtick substitution in an unquoted here-document that kills from a search is refused, since the shell runs it whatever reads the body", () => {
  const documents: ((body: string) => string)[] = [
    (body) => `cat <<EOF > notes.txt\n${body}\nEOF`,
    (body) => `cat <<-EOF\n\t${body}\n\tEOF`,
    (body) => `git commit -m "$(cat <<EOF\n${body}\nEOF\n)"`,
  ];
  const bodies = [
    "stopped $(pkill -f gate)",
    "stopped `pkill -f gate`",
    "$(timeout 5 pkill -f gate)",
    "$(pgrep -f gate | xargs kill)",
    "`pgrep -f gate | env A=1 xargs kill`",
    "$(kill $(pgrep -f gate))",
    "'$(pkill -f gate)'",
    "it's $(pkill -f gate)",
    "# $(pkill -f gate)",
    "a backslash \\\\$(pkill -f gate)",
    "$(\n  pkill -f gate\n)",
    "$(date) then $(pkill -f gate)",
  ];
  assert.deepEqual(letThrough(documents.flatMap((document) => bodies.map(document))), []);
});

test("3.59 · after arithmetic holding << a kill from a search on a following line is refused, bare or behind a keyword, NAME=value word or wrapper, and a harmless following line goes ahead", () => {
  const arithmetic = ["echo $((1<<2))", "echo $(( 1 << 2 ))", "(( x <<= 1 ))", "x=$((1<<4))", "if (( x << 2 > 3 )); then :; fi"];
  const following = ["pkill -f gate", "pgrep -f gate | xargs kill", "pgrep -f gate | env A=1 xargs kill", "kill $(pgrep -f gate)", "echo next\npkill -f gate", ...led("@pkill -f gate")];
  const harmless = ["kill 4242", "pkill gate", "ps aux | grep node", "pgrep -f gate | wc -l", "echo 'pkill -f gate'", "echo next\nkill $(cat app.pid)"];
  const after = (lines: readonly string[]) => arithmetic.flatMap((first) => lines.map((line) => `${first}\n${line}`));
  assert.deepEqual({ letThrough: letThrough(after(following)), refused: after(harmless).filter(killsFromSearch) }, { letThrough: [], refused: [] });
});

test("3.59 · a here-document su reads is refused when it kills from a search: su, su -, su with a user, sudo su and a pipe into su", () => {
  const documents: ((body: string) => string)[] = [
    (body) => `su <<'EOF'\n${body}\nEOF`,
    (body) => `su <<EOF\n${body}\nEOF`,
    (body) => `su - <<'EOF'\n${body}\nEOF`,
    (body) => `su - postgres <<'EOF'\n${body}\nEOF`,
    (body) => `sudo su <<'EOF'\n${body}\nEOF`,
    (body) => `sudo su - <<'EOF'\n${body}\nEOF`,
    (body) => `/bin/su root <<'EOF'\n${body}\nEOF`,
    (body) => `cat <<'EOF' | sudo su -\n${body}\nEOF`,
  ];
  assert.deepEqual(letThrough(documents.flatMap((document) => BODIES.map(document))), []);
});

test("3.59 · a commit message in a quoted here-document whose body says bash, sh or su goes ahead, since a body's words run no shell", () => {
  const messages = [
    "run it with bash; pkill -f gate is refused",
    "the sh script\n\npgrep -f gate | xargs kill",
    "bash -c and sh -c are read; kill $(pgrep -f gate)",
    "sh\npkill -f gate",
    "`bash` and `sh` and `su` read a body; pkill -f gate",
    "Use /bin/bash, not /bin/sh; pkill -f gate",
  ];
  const documents: ((body: string) => string)[] = [
    (body) => `git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`,
    (body) => `git add . && git commit -m "$(cat <<'EOF'\n${body}\nEOF\n)"`,
    (body) => `gh pr create --title guard --body "$(cat <<'EOF'\n${body}\nEOF\n)"`,
    (body) => `cat <<'EOF' > notes.md\n${body}\nEOF`,
  ];
  assert.deepEqual(documents.flatMap((document) => messages.map(document)).filter(killsFromSearch), []);
});

const WRITTEN_AND_RUN: ((body: string) => string)[] = [
  (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\nchmod +x stop.sh && ./stop.sh`,
  (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\n./stop.sh`,
  (body) => `cat <<EOF > scripts/stop.sh\n${body}\nEOF\nscripts/stop.sh --all`,
  (body) => `cat > /tmp/stop.sh <<'EOF'\n${body}\nEOF\n/tmp/stop.sh`,
  (body) => `tee stop.sh <<'EOF'\n${body}\nEOF\nchmod 755 stop.sh; sudo ./stop.sh`,
  (body) => `cat <<'EOF' > stop.sh\n${body}\nEOF\nnohup ./stop.sh > stop.log 2>&1 &`,
  (body) => `cat <<'EOF' > ./stop.sh\n${body}\nEOF\nif true; then env A=1 timeout 5 ./stop.sh; fi`,
  (body) => `for i in 1 2; do ./stop.sh; cat <<'EOF' > stop.sh\n${body}\nEOF\ndone`,
];

test("3.59 · a script written from a here-document by cat or tee and run by its path in the same command is refused when its body kills from a search", () => {
  assert.deepEqual(letThrough(WRITTEN_AND_RUN.flatMap((document) => BODIES.map(document))), []);
});

test("3.59 · a here-document goes ahead when the script it writes holds no kill from a search, or when no path run is one the command also names", () => {
  const harmless = ["echo stopped", "kill $(cat app.pid)", "pkill gate", "echo 'pkill -f gate'"];
  const written = (after: string) => `cat <<'EOF' > stop.sh\npkill -f gate\nEOF\n${after}`;
  const commands = [
    ...WRITTEN_AND_RUN.flatMap((document) => harmless.map(document)),
    written("./build.sh"),
    written("other/stop.sh"),
    written("/usr/bin/wc -l stop.sh"),
    written("chmod +x ./stop.sh"),
    written("chmod +x stop.sh && git add ./stop.sh"),
    "/usr/bin/cat <<'EOF' > notes.md\npkill -f gate\nEOF",
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

test("3.59 · a here-document given to the shell sudo starts, with -s, -i, --shell or --login, is refused when it kills from a search", () => {
  const shells = ["sudo -s", "sudo -i", "sudo --shell", "sudo --login", "sudo -u root -s", "sudo -iu postgres", "sudo -E -s", "/usr/bin/sudo -i"];
  const documents: ((body: string) => string)[] = [
    ...shells.map((shell) => (body: string) => `${shell} <<'EOF'\n${body}\nEOF`),
    (body) => `sudo -i <<EOF\n${body}\nEOF`,
    (body) => `cat <<'EOF' | sudo -s\n${body}\nEOF`,
  ];
  assert.deepEqual(letThrough(documents.flatMap((document) => BODIES.map(document))), []);
});

test("3.59 · a here-document goes ahead when sudo starts no shell, as sudo tee writing a file, and when the shell sudo starts is given nothing that kills from a search", () => {
  const writers = ["sudo tee /etc/stop.sh", "sudo tee -i notes.md", "sudo -S tee notes.md", "sudo -u sam tee -a notes.md", "sudo -umysql tee notes.md", "sudo --preserve-env tee notes.md", "sudo --set-home tee notes.md"];
  const commands = [
    ...writers.flatMap((writer) => BODIES.map((body) => `${writer} <<'EOF'\n${body}\nEOF`)),
    "sudo -s <<'EOF'\necho stopped\nEOF",
    "sudo -i <<'EOF'\nkill 4242\nEOF",
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

test("3.59 · a kill given a backtick search inside brackets or a substitution is refused", () => {
  assert.deepEqual(letThrough([
    "(kill `pgrep -f gate`)",
    "(cd /tmp && kill -9 `pgrep -f gate`)",
    "echo $(kill `pgrep -f gate`)",
    'echo "$(kill `pgrep -f gate`)"',
  ]), []);
});

test("3.59 · a substitution standing after other words in its double-quoted string runs, so a kill from a search in it is refused", () => {
  assert.deepEqual(letThrough([
    'echo "stopping $(pkill -f gate)"',
    'echo "stopped: `pgrep -f gate | xargs kill`"',
    'kill "1234 $(pgrep -f gate)"',
    'git commit -m stop --trailer by="the run $(pkill -f gate)"',
  ]), []);
});

test("3.59 · the text after a substitution in a double-quoted string is plain words, so a kill named there goes ahead", () => {
  const commands = [
    'echo "$(date); pkill -f gate"',
    'echo "stopped at $(date); pgrep -f gate | xargs kill"',
    'echo "`date`; pkill -f gate"',
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

const LEADING_REDIRECTS = ["2>/dev/null", "2> /dev/null", "2>&1", "&>gate.log", ">>gate.log", "</dev/null", "<<<y", "2>/dev/null >gate.log"];

test("3.59 · a kill from a search is refused with a redirect before the command, after a keyword or wrapper, or between its words", () => {
  const commands = [
    ...LEADING_REDIRECTS.map((redirect) => `${redirect} pkill -f gate`),
    "<<EOF pkill -f gate\ny\nEOF",
    "sudo 2>/dev/null pkill -f gate",
    "if true; then 2>/dev/null pkill -f gate; fi",
    "time 2>/dev/null pkill -f gate",
    "timeout 2>/dev/null 5 pkill -f gate",
    "sudo -u 2>/dev/null me pkill -f gate",
    "pkill 2>/dev/null -f gate",
    "2>/dev/null pgrep -f gate | xargs kill",
    "2>/dev/null ps aux | xargs kill",
    "pgrep -f gate | 2>/dev/null xargs kill",
    "pgrep -f gate | sudo 2>&1 xargs -r kill -9",
    "pgrep -f gate | xargs 2>/dev/null kill",
    "2>/dev/null xargs kill < <(pgrep -f gate)",
    "2>/dev/null bash -c 'pkill -f gate'",
    "bash 2>/dev/null -c 'pkill -f gate'",
    "bash -c 2>/dev/null 'pkill -f gate'",
    "2>/dev/null eval pkill -f gate",
  ];
  assert.deepEqual(letThrough(commands), []);
});

test("3.59 · a script written from a here-document and run or sourced behind a redirect, and a here-document given to the shell sudo starts with a redirect among its words, are refused when the body kills from a search", () => {
  const written = (run: string) => `cat <<'EOF' > stop.sh\npkill -f gate\nEOF\n${run}`;
  assert.deepEqual(letThrough([
    written("2>/dev/null ./stop.sh"),
    written("nohup 2>&1 ./stop.sh"),
    written("2>/dev/null source stop.sh"),
    "2>/dev/null sudo -s <<'EOF'\npkill -f gate\nEOF",
    "sudo 2>/dev/null -s <<'EOF'\npkill -f gate\nEOF",
  ]), []);
});

test("3.59 · a redirect's target is not the command's name, so a command that only writes to or reads from a file named kill or pkill, and a harmless command behind a redirect, go ahead", () => {
  const commands = [
    "> pkill echo -f",
    ">pkill cat -f",
    "pgrep -f gate | > kill cat",
    "pgrep -f gate | < kill cat",
    "pgrep -f gate > kill",
    "echo > pkill -f",
    "2>/dev/null echo pkill -f gate",
    "2>/dev/null kill 4242",
    "2>/dev/null pgrep -f gate | wc -l",
    "2>&1 pkill gate",
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

test("3.59 · a kill from a search stays refused when a redirect's target is a substitution, or holds or feeds what kills", () => {
  assert.deepEqual(letThrough([
    "kill > $(mktemp) $(pgrep -f gate)",
    "> $(mktemp) kill $(pgrep -f gate)",
    '> "$(pkill -f gate)" echo stopping',
    "<<'EOF' bash\npkill -f gate\nEOF",
  ]), []);
});

test("3.59 · a kill from a search is refused when a redirect's target opens a backtick substitution holding spaces, before the kill or holding the pkill itself", () => {
  assert.deepEqual(letThrough([
    "> `mktemp -u` kill `pgrep -f gate`",
    "kill > `mktemp -u` `pgrep -f gate`",
    "echo stopping > `pkill -f gate`",
    "> `pkill -f gate` echo stopping",
  ]), []);
});

test("3.59 · a script written from a here-document and run by a redirect's target that is a backtick substitution is refused when its body kills from a search", () => {
  const written = (run: string) => `cat <<'EOF' > stop.sh\npkill -f gate\nEOF\n${run}`;
  assert.deepEqual(letThrough([
    written("echo stopping > `./stop.sh`"),
    written("echo stopping 2>`./stop.sh`"),
    written("> `./stop.sh` echo stopping"),
  ]), []);
});

test("3.59 · around a command holding only a redirect the separators, pipes and brackets still hold: a search after it inside a substitution is fed to the kill, and a search ended before it is not carried into the pipe after it", () => {
  const killing = ["kill $(> gate.log; pgrep -f gate)", "xargs kill < <(> gate.log; pgrep -f gate)"];
  const harmless = ["pgrep -f gate; > gate.log | xargs kill", "pgrep -f gate\n> gate.log | xargs kill"];
  assert.deepEqual({ letThrough: letThrough(killing), refused: harmless.filter(killsFromSearch) }, { letThrough: [], refused: [] });
});

test("3.59 · a kill from a search is refused behind a redirect whose target is written with a backtick substitution holding spaces", () => {
  assert.deepEqual(letThrough([
    "2>log.`date +%F` pkill -f gate",
    ">>gate.`date +%s`.log pkill -f gate",
    "sudo 2>log.`date +%F` pkill -f gate",
    "2>log.`date +%F` pgrep -f gate | xargs kill",
    "pgrep -f gate | 2>log.`date +%F` xargs kill",
    "> `mktemp -u` bash -c 'pkill -f gate'",
    "> `mktemp -u` eval pkill -f gate",
  ]), []);
});

test("3.59 · a word after a redirect that closes a backtick substitution stays in the command, so a kill from a search after the substitution is refused", () => {
  assert.deepEqual(letThrough([
    "`true 2>/dev/null` pkill -f gate",
    "pgrep -f gate | xargs `true > gate.log` kill",
  ]), []);
});

test("3.59 · a backtick substitution no redirect opens ends with its closing backtick, so a pkill after it is refused", () => {
  assert.deepEqual(letThrough(["`true ignored` pkill -f gate"]), []);
});

test("3.59 · a kill from a search on the line after a here-document opened in a backtick substitution, whose delimiter closes it, is refused", () => {
  assert.deepEqual(letThrough(["echo `cat <<EOF`\npkill -f gate"]), []);
});

test("3.59 · a subshell closed before a command holding only a redirect is not closed again after it, so a search later in the same substitution is still fed to the kill", () => {
  assert.deepEqual(letThrough(["kill $( (true) > gate.log; pgrep -f gate)"]), []);
});

test("3.59 · behind redirects a command that kills nothing a search found goes ahead: a file named pkill written inside a backtick substitution, a kill writing to a process substitution, a new line after a pipe into a file, and text joined to a target after its backtick substitution", () => {
  const commands = [
    "echo `> pkill echo -f`",
    "kill 4242 2>gate.log > >(pgrep -f gate)",
    "pgrep -f gate | > gate.log\nxargs kill",
    "pkill gate > `date`-full",
    "pgrep -f gate | xargs echo > `mktemp`/kill",
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

test("3.59 · no part of a redirect's target written with a backtick substitution holding spaces is read as a word of the command: not the text joined after it, and not a file redirected to inside it", () => {
  const commands = [
    "pkill gate > `date +%F`-full",
    "pgrep -f gate | xargs echo > `mktemp -d`/kill",
    "> `> pkill cat -f`",
  ];
  assert.deepEqual(commands.filter(killsFromSearch), []);
});

test("3.59 · an earlier redirect to a $(…) target changes nothing later: a kill given no search, writing to a process substitution, goes ahead", () => {
  assert.deepEqual(["> $(mktemp) true; kill 4242 > >(pgrep -f gate)"].filter(killsFromSearch), []);
});

test("3.59 · a redirect's target that also closes the backtick substitution it opens in is not read as the command's name, so a read or write of a file named kill goes ahead", () => {
  assert.deepEqual(["pgrep -f gate | echo `> kill`", "pgrep -f gate | cat `< kill`"].filter(killsFromSearch), []);
});

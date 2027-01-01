export function noticeboard(tell) {
  const boards = new Map();
  const boardLines = async (at) => {
    if (!boards.has(at?.folder)) boards.set(at?.folder, await tell(["noticeboard"], at));
    return boards.get(at?.folder).split("\n");
  };
  return {
    holds: async (session, at) => (await boardLines(at)).some((line) => /^\s*- (?:increment|capability) /.test(line) && line.includes(` ${session} `)),
    claimedByOther: async (capability, pr, at) => (await boardLines(at)).some((line) => line.trimStart().startsWith(`- capability ${capability} `) && !line.split(" (")[0].endsWith(` pull-request-${pr}`)),
  };
}

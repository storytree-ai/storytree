import { TEST_FILE } from "./assertions.mjs";
import { repoFile } from "./nodes.mjs";

const STAND_IN = /(?:^|[\\/])(?:gh|git)\.cmd$/;
const HELPER_FILE = /(?:^|\/)testing\//;
const PATH_KEYS = new Set(["PATH", "Path"]);

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      unrun: "names a .cmd stand-in for a program storytree starts without a shell, in a test that sets PATH: on Windows a shell-less start finds only an .exe, so the stand-in is never run (escape_fb727ce550a2): write an .exe stand-in, or skip there with platform:posix and its reason",
    },
  },
  create(context) {
    const file = repoFile(context);
    if (!TEST_FILE.test(file) && !HELPER_FILE.test(file)) return {};
    const standIns = [];
    let setsPath = false;
    const collect = (node, text) => {
      if (STAND_IN.test(text)) standIns.push(node);
    };
    return {
      Literal(node) {
        collect(node, node.value);
      },
      TemplateLiteral(node) {
        collect(node, node.quasis.at(-1).value.cooked);
      },
      ObjectExpression(node) {
        setsPath ||= node.properties.some(({ key }) => PATH_KEYS.has(key?.name ?? key?.value));
      },
      AssignmentExpression({ left }) {
        setsPath ||= PATH_KEYS.has(left.property?.name);
      },
      "Program:exit"() {
        if (setsPath) for (const node of standIns) context.report({ node, messageId: "unrun" });
      },
    };
  },
};

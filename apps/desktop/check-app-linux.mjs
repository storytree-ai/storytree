import path from "node:path";
import { startApp, throwawayApp } from "./throwaway-app.mjs";

const app = await throwawayApp("storytree-app-");
const screenshot = path.resolve(process.env.STORYTREE_SMOKE_SCREENSHOT ?? path.join(app.home, "smoke.png"));
const STRESS_ROUNDS = "3";

let code = 1;
try {
  await app.seeded(async (storytree) => {
    const project = await storytree.openProject("smoke");
    const story = await project.addStory({ title: "Smoke story" });
    await project.addCapability({ title: "Smoke capability", story: story.id });
  });

  const args = ["--smoke", "--stress", STRESS_ROUNDS, "--screenshot", screenshot, ...process.argv.slice(2)];
  code = await new Promise((resolve, reject) => {
    const child = startApp(args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (exitCode, signal) => { if (signal !== null) console.error(`check-app-linux: the app was ended by ${signal}`); resolve(exitCode ?? 1); });
  });
  console.log(`check-app-linux: the app exited ${code}`);
} finally {
  app.remove();
}
process.exit(code);

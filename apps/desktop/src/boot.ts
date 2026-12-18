// oxlint-disable effecttsgo/node-builtin-import -- picks the fork's home at process start, before any Effect runtime exists
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

// Vlad's fork: a fork build ("t3codeFlavor": "fork" in the packaged package.json) runs beside the
// stock app. Before anything else reads the environment, point it at its own T3 home and Electron
// profile, so it never opens the stock app's ~/.t3 or its profile and single-instance lock.
function readFlavor(): string | undefined {
  try {
    const raw = NodeFS.readFileSync(NodePath.join(__dirname, "../../../package.json"), "utf8");
    const parsed: { t3codeFlavor?: unknown } = JSON.parse(raw);
    return typeof parsed.t3codeFlavor === "string" ? parsed.t3codeFlavor : undefined;
  } catch {
    return undefined;
  }
}

if (readFlavor() === "fork") {
  const home = NodeOS.homedir();
  process.env.T3CODE_FORK_BUILD = "1";
  process.env.T3CODE_HOME = NodePath.join(home, ".t3-fork");
  process.env.T3CODE_DESKTOP_USER_DATA_DIR = NodePath.join(
    home,
    "Library/Application Support/t3code-fork",
  );
}

require("./compileCache.cjs");
require("./main.cjs");

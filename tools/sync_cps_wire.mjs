import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The browser, desktop bundler and WeChat each load files from their own project root.
const root = fileURLToPath(new URL("../", import.meta.url));
const canonical = fs.readFileSync(path.join(root, "miniprogram/utils/cps-wire.js"));
const targets = ["frontend/cps-wire.js", "pla/frontend/cps-wire.js",
  "pla/miniprogram/utils/cps-wire.js", "power-compare/src/cps-wire.js"];
const check = process.argv.includes("--check");
for (const relative of targets) {
  const filename = path.join(root, relative);
  if (check) {
    if (!canonical.equals(fs.readFileSync(filename))) throw new Error(`CPS wire copy drift: ${relative}`);
  } else {
    fs.writeFileSync(filename, canonical);
  }
}

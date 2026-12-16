import { execFileSync } from "node:child_process";
import { readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { build, dist as chromiumDist, firefoxDist, root } from "./build.mjs";
import { checkPackage, releaseVersion } from "./store/release.mjs";

const firefox = process.argv.includes("--firefox");
const dist = firefox ? firefoxDist : chromiumDist;
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const template = JSON.parse(await readFile(join(root, "static", "manifest.json"), "utf8"));
if (template.version !== releaseVersion(version).manifestVersion) {
  throw new Error("Update static/manifest.json to match package.json before packaging");
}
await build({ release: true, firefox });
const output = join(root, `autonomi-${version}${firefox ? "-firefox" : ""}.zip`);
// zip updates existing archives in place. Start fresh so deleted files never ship.
const temporary = join(root, `.autonomi-${process.pid}.zip`);
try {
  execFileSync("zip", ["-q", "-X", "-r", temporary, ".", "-x", "*.map", "*/.DS_Store", ".DS_Store"], { cwd: dist });
  checkPackage(temporary, firefox ? "firefox" : "chrome", version);
  await rename(temporary, output);
  console.log(`Created ${output}`);
} finally {
  await rm(temporary, { force: true });
}

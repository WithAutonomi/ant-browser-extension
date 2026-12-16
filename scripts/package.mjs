import { execFileSync } from "node:child_process";
import { readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { build, dist as chromiumDist, firefoxDist, root } from "./build.mjs";

const firefox = process.argv.includes("--firefox");
const dist = firefox ? firefoxDist : chromiumDist;
await build({ release: true, firefox });
const { version } = JSON.parse(await readFile(join(dist, "manifest.json"), "utf8"));
const output = join(root, `autonomi-${version}${firefox ? "-firefox" : ""}.zip`);
// zip updates existing archives in place. Start fresh so deleted files never ship.
const temporary = join(root, `.autonomi-${process.pid}.zip`);
try {
  execFileSync("zip", ["-q", "-X", "-r", temporary, ".", "-x", "*.map", "*/.DS_Store", ".DS_Store"], { cwd: dist });
  execFileSync("unzip", ["-tq", temporary]);
  const manifest = JSON.parse(execFileSync("unzip", ["-p", temporary, "manifest.json"], { encoding: "utf8" }));
  if (manifest.version !== version) throw new Error("Unexpected packaged version");
  // Existing Firefox installations only receive updates under the original AMO ID.
  if (firefox && manifest.browser_specific_settings?.gecko?.id !== "autonomi@webex") {
    throw new Error("Packaged Firefox ID must match the published add-on (autonomi@webex)");
  }
  await rename(temporary, output);
  console.log(`Created ${output}`);
} finally {
  await rm(temporary, { force: true });
}

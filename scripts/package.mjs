import { execFileSync } from "node:child_process";
import { readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { build, dist, root } from "./build.mjs";

await build({ release: true });
const { version } = JSON.parse(await readFile(join(dist, "manifest.json"), "utf8"));
const output = join(root, `autonomi-${version}.zip`);
// zip updates existing archives in place. Start fresh so deleted files never ship.
const temporary = join(root, `.autonomi-${process.pid}.zip`);
try {
  execFileSync("zip", ["-q", "-X", "-r", temporary, ".", "-x", "*.map", "*/.DS_Store", ".DS_Store"], { cwd: dist });
  execFileSync("unzip", ["-tq", temporary]);
  const manifest = JSON.parse(execFileSync("unzip", ["-p", temporary, "manifest.json"], { encoding: "utf8" }));
  if (manifest.version !== version) throw new Error("Unexpected packaged version");
  await rename(temporary, output);
  console.log(`Created ${output}`);
} finally {
  await rm(temporary, { force: true });
}

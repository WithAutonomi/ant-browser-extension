import { stat } from "node:fs/promises";
import { join } from "node:path";
import { dist, firefoxDist } from "./build.mjs";

// content.js runs on every page. The network SDK runs once, in Chromium's
// offscreen page or Firefox's persistent background page.
const common = { content: 48, popup: 32, viewer: 48 };
for (const [directory, budgets] of [
  [dist, { ...common, background: 64, offscreen: 256, player: 16 }],
  [firefoxDist, { ...common, background: 256, consent: 8 }],
]) {
  for (const [name, limit] of Object.entries(budgets)) {
    const path = join(directory, name + ".js");
    const { size } = await stat(path);
    console.log(`${path}: ${(size / 1024).toFixed(1)} / ${limit} KiB`);
    if (size > limit * 1024) process.exitCode = 1;
  }
}

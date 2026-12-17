import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { publishChrome } from "./chrome.mjs";
import { publishFirefox } from "./firefox.mjs";
import { checkPackage, releaseVersion } from "./release.mjs";

export async function submit(tag, stores, chromeTarget, env, directory = ".") {
  const version = tag.slice(1);
  const { candidate } = releaseVersion(version);
  if (!tag.startsWith("v") || !(candidate ? ["rc"] : ["chrome", "firefox", "both"]).includes(stores)) {
    throw new Error("Store submission requires a final vX.Y.Z tag. Only vX.Y.Z-rc.N can be signed unlisted.");
  }

  const chrome = stores === "chrome" || stores === "both";
  const firefox = stores !== "chrome";
  const prefix = join(directory, `autonomi-${version}`);
  const source = `${prefix}-source.zip`;
  const required = [];
  if (chrome) {
    checkPackage(`${prefix}.zip`, "chrome", version);
    required.push("CWS_PUBLISHER_ID", "CWS_CLIENT_ID", "CWS_CLIENT_SECRET", "CWS_REFRESH_TOKEN");
  }
  if (firefox) {
    checkPackage(`${prefix}-firefox.zip`, "firefox", version);
    execFileSync("unzip", ["-tq", source]);
    const pkg = JSON.parse(execFileSync("unzip", ["-p", source, "package.json"], { encoding: "utf8" }));
    if (pkg.version !== version) throw new Error("Source archive version does not match the tag");
    if (candidate && !env.WEB_EXT_API_KEY && !env.WEB_EXT_API_SECRET) {
      console.warn("::warning::AMO signing is not configured. Only the unsigned Firefox ZIP is available.");
      return;
    }
    required.push("WEB_EXT_API_KEY", "WEB_EXT_API_SECRET");
  }
  const missing = required.filter((name) => !env[name]);
  if (missing.length) throw new Error(`Missing store configuration: ${missing.join(", ")}`);

  // Preflight both stores before making the first submission.
  if (chrome) await publishChrome(`${prefix}.zip`, version, chromeTarget, env);
  if (firefox) await publishFirefox(`${prefix}-firefox.zip`, source, version, env);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [, , tag, stores, chromeTarget] = process.argv;
  await submit(tag, stores, chromeTarget, process.env);
}

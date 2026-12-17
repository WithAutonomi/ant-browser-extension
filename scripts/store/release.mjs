import { execFileSync } from "node:child_process";

// These are the existing listings. Uploading to a new ID would strand installed users.
export const chromeId = "fagdbpnnkoeolafpoinopacegoljiedi";
export const firefoxId = "autonomi@webex";

export function releaseVersion(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/u.exec(version);
  if (!match || match.slice(1).some((part) => Number(part) > 65535) || version === "0.0.0") {
    throw new Error(`Invalid extension version: ${version}`);
  }
  // The fourth numeric component gives unlisted Firefox builds their own versions.
  return { manifestVersion: version.replace("-rc.", "."), candidate: Boolean(match[4]) };
}

export function checkPackage(path, browser, version) {
  execFileSync("unzip", ["-tq", path]);
  const manifest = JSON.parse(execFileSync("unzip", ["-p", path, "manifest.json"], { encoding: "utf8" }));
  if (manifest.version !== releaseVersion(version).manifestVersion) {
    throw new Error(`Unexpected manifest version in ${path}: ${manifest.version}`);
  }
  const gecko = manifest.browser_specific_settings?.gecko;
  if (browser === "firefox") {
    if (gecko?.id !== firefoxId) throw new Error(`Expected Firefox add-on ID ${firefoxId} in ${path}`);
  } else if (gecko || !manifest.background?.service_worker) {
    throw new Error(`Expected a Chromium package in ${path}`);
  }
}

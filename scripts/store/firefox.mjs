import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { firefoxId, releaseVersion } from "./release.mjs";

const origin = "https://addons.mozilla.org";
const versions = `/addons/addon/${encodeURIComponent(firefoxId)}/versions/`;

function jwt(env) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({ iss: env.WEB_EXT_API_KEY, jti: randomUUID(), iat: now - 5, exp: now + 240 });
  const signature = createHmac("sha256", env.WEB_EXT_API_SECRET).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

export async function publishFirefox(path, source, version, env) {
  const { candidate, manifestVersion } = releaseVersion(version);
  const channel = candidate ? "unlisted" : "listed";
  async function request(endpoint, body) {
    const response = await fetch(`${origin}/api/v5${endpoint}`, {
      headers: { Authorization: `JWT ${jwt(env)}` },
      method: body ? "POST" : "GET",
      body,
    });
    if (!response.ok) throw new Error(`AMO ${endpoint} (HTTP ${response.status}): ${await response.text()}`);
    return response.json();
  }

  const form = new FormData();
  form.set("channel", channel);
  form.set("upload", new Blob([await readFile(path)], { type: "application/zip" }), basename(path));
  let upload = await request("/addons/upload/", form);
  for (let attempt = 0; !upload.processed && attempt < 60; attempt++) {
    await sleep(5000);
    upload = await request(`/addons/upload/${upload.uuid}/`);
  }
  if (!upload.processed || !upload.valid || upload.version !== manifestVersion || upload.channel !== channel) {
    throw new Error(`AMO did not validate ${manifestVersion} for ${channel}: ${JSON.stringify(upload.validation?.messages)}`);
  }

  // Send source with the version so a listed submission never waits for a second upload.
  const submission = new FormData();
  submission.set("upload", upload.uuid);
  submission.set("source", new Blob([await readFile(source)], { type: "application/zip" }), basename(source));
  let result = await request(versions, submission);
  if (result.version !== manifestVersion || result.channel !== channel || !result.source) {
    throw new Error("Check the submitted version, channel and source in the AMO dashboard before retrying");
  }
  console.log(`Firefox ${manifestVersion} submitted (${channel}) with source`);
  if (!candidate) return;

  // Only release candidates need a signed, self-distributed file.
  for (let attempt = 0; result.file?.status !== "public" && attempt < 60; attempt++) {
    if (result.file?.status === "disabled") throw new Error("AMO disabled the release candidate. Check the dashboard.");
    await sleep(10000);
    result = await request(`${versions}${result.id}/`);
  }
  if (result.file?.status !== "public") throw new Error("Signing still pending. Retrieve the XPI from AMO when approved.");
  const url = new URL(result.file.url);
  if (url.origin !== origin) throw new Error("Unexpected AMO download URL");
  const download = await fetch(url, { headers: { Authorization: `JWT ${jwt(env)}` } });
  if (!download.ok) throw new Error(`AMO download failed (HTTP ${download.status})`);
  const bytes = Buffer.from(await download.arrayBuffer());
  if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` !== result.file.hash) {
    throw new Error("Signed XPI checksum mismatch");
  }
  await writeFile(path.replace(/\.zip$/u, ".xpi"), bytes);
}

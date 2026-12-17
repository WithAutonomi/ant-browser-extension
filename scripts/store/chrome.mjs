import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { chromeId } from "./release.mjs";

const api = "https://chromewebstore.googleapis.com";

export async function publishChrome(path, version, target, env) {
  if (!["staged", "default"].includes(target)) throw new Error("Choose staged or default Chrome publication");
  const publishType = target === "staged" ? "STAGED_PUBLISH" : "DEFAULT_PUBLISH";
  const token = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.CWS_CLIENT_ID,
      client_secret: env.CWS_CLIENT_SECRET,
      refresh_token: env.CWS_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  if (!token.ok) throw new Error(`Chrome OAuth request failed (HTTP ${token.status})`);
  const { access_token } = await token.json();
  if (!access_token) throw new Error("Chrome OAuth response missing token");

  const item = `/v2/publishers/${encodeURIComponent(env.CWS_PUBLISHER_ID)}/items/${chromeId}`;
  async function request(url, options = {}) {
    const response = await fetch(api + url, {
      ...options,
      headers: { Authorization: `Bearer ${access_token}`, ...options.headers },
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(`Chrome Web Store (HTTP ${response.status}): ${error.error?.message ?? "request failed"}`);
    }
    const result = await response.json();
    if (result.itemId !== chromeId) throw new Error("Unexpected Chrome Web Store item");
    return result;
  }

  const upload = await request(`/upload${item}:upload`, {
    method: "POST",
    headers: { "Content-Type": "application/zip" },
    body: await readFile(path),
  });
  let state = upload.uploadState;
  for (let attempt = 0; state === "IN_PROGRESS" && attempt < 60; attempt++) {
    await sleep(5000);
    state = (await request(`${item}:fetchStatus`)).lastAsyncUploadState;
  }
  if (state !== "SUCCEEDED" || (upload.crxVersion && upload.crxVersion !== version)) {
    throw new Error(`Chrome upload failed or returned the wrong version (${state}, ${upload.crxVersion ?? "unknown"})`);
  }
  const submission = await request(`${item}:publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publishType }),
  });
  if (!["PENDING_REVIEW", "STAGED", "PUBLISHED", "PUBLISHED_TO_TESTERS"].includes(submission.state)) {
    throw new Error(`Unexpected Chrome submission state: ${submission.state}`);
  }
  console.log(`Chrome ${version} (${publishType}): ${submission.state}`);
}

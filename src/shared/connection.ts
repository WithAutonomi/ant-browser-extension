/** The SDK also uses CONNECTION_FAILED for incompatible bootstrap peers. */
export function isTransientConnectionError(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === "CONNECTION_FAILED" && !/outside the selected seed profile|does not support the shared storage protocol/iu.test(message ?? "");
}

/** The empty bootstrap selects mainnet. Each custom bootstrap is distinct. */
export function checkBootstrap(expected: string | undefined, current: string): void {
  if (expected !== undefined && expected !== current) {
    throw new Error("Network settings changed. Reopen this link to use the current network.");
  }
}

/** A sandbox may see this value. Scope it to the site's address so two
 * sites cannot use the host's network ID to recognise the same browser. */
export async function siteNetworkToken(networkId: string, link: string): Promise<string> {
  const data = new TextEncoder().encode(`${networkId}/${link}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}

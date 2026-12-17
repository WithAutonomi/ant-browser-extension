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

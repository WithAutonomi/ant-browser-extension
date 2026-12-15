/** The SDK also uses CONNECTION_FAILED for incompatible bootstrap peers. */
export function isTransientConnectionError(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === "CONNECTION_FAILED" && !/outside the selected seed profile|does not support the shared storage protocol/iu.test(message ?? "");
}

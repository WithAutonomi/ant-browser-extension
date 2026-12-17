/** Prior to Firefox 140 the manifest declaration is ignored on desktop.
 * Detect support through permissions.getAll(), including on browser upgrades. */
export const CONSENT_KEY = "firefoxNetworkConsent";

export async function networkConsent(): Promise<"native" | "pending" | "accepted" | "declined" | "blocked"> {
  const permissions = await chrome.permissions.getAll();
  const choice = (await chrome.storage.local.get(CONSENT_KEY))[CONSENT_KEY];
  if ("data_collection" in permissions) {
    const types = permissions.data_collection;
    if (!Array.isArray(types) || !types.includes("browsingActivity")) return "blocked";
    // Keep an explicit refusal if Firefox itself was upgraded.
    if (choice !== false) return "native";
  }
  return choice === true ? "accepted" : choice === false ? "declined" : "pending";
}

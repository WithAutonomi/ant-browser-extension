import { CONSENT_KEY, networkConsent } from "./consent.js";

if (window !== window.top) throw new Error("Consent cannot be given in a frame");

const result = document.querySelector<HTMLElement>("#decision")!;
const choices = document.querySelector<HTMLElement>("#choices")!;
const state = await networkConsent();
if (state === "blocked" || state === "native") {
  choices.hidden = true;
  result.textContent = "Firefox manages this permission in the Add-ons Manager.";
} else {
  choices.hidden = false;
  for (const button of choices.querySelectorAll("button")) {
    button.addEventListener("click", async () => {
      const allow = button.id === "allow";
      choices.hidden = true;
      try {
        await chrome.storage.local.set({ [CONSENT_KEY]: allow });
        result.textContent = allow
          ? "Access allowed. Reload any open pages to load Autonomi content."
          : "Access declined. Autonomi will stay offline.";
      } catch {
        choices.hidden = false;
        result.textContent = "Could not save your choice. Please try again.";
      }
    });
  }
}

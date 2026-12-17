import { parseSource, streamPath, viewerPath, type AntSource } from "../shared/link.js";
import type { TabDisposition } from "../shared/protocol.js";
import { searchRedirectRule, SEARCH_REDIRECT_RULE_ID } from "../shared/search-redirect.js";

chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  void installSearchRedirect();
  if (reason === "update" && previousVersion && /^0\.[012](?:\.|$)/u.test(previousVersion)) {
    void chrome.storage.local.set({ showDaemonNotice: true });
    void chrome.storage.local.remove(["daemonStatus", "updateCache", "downloads", "uiLocale"]);
  }
});
chrome.runtime.onStartup.addListener(() => void installSearchRedirect());

// Firefox suggestions are plain text. Chromium accepts highlighted XML.
const scheme = FIREFOX ? "ant://" : "<match>ant://</match>";
chrome.omnibox.onInputStarted.addListener(() => {
  chrome.omnibox.setDefaultSuggestion({
    description: `Open an Autonomi address or ${scheme} link`,
  });
});

chrome.omnibox.onInputChanged.addListener((text, suggest) => {
  const source = parseSource(text);
  const link = source && shorten(source.link);
  const title = link && !FIREFOX ? `<url>${escapeXml(link)}</url>` : link;
  chrome.omnibox.setDefaultSuggestion({
    description: title ? `Open ${title} from the Autonomi Network` : `Paste an Autonomi address or ${scheme} link`,
  });
  suggest([]);
});

chrome.omnibox.onInputEntered.addListener((text, disposition) => {
  const source = parseSource(text);
  const tabDisposition: TabDisposition =
    disposition === "newForegroundTab" ? "foreground" : disposition === "newBackgroundTab" ? "background" : "current";
  if (source) {
    void openLink(source, tabDisposition);
  } else {
    void chrome.tabs.update({ url: chrome.runtime.getURL(viewerPath()) });
  }
});

/** Page clicks and omnibox entries share the same target and tab handling. */
export async function openLink(source: AntSource, disposition: TabDisposition, tab?: chrome.tabs.Tab, download = false): Promise<void> {
  const url = chrome.runtime.getURL(FIREFOX ? viewerPath(source, { download }) : streamPath(source, { download }));
  if (disposition === "current") {
    if (tab?.id !== undefined) await chrome.tabs.update(tab.id, { url });
    else await chrome.tabs.update({ url });
    return;
  }
  await chrome.tabs.create({
    url,
    active: disposition === "foreground",
    ...(tab?.id !== undefined ? { openerTabId: tab.id } : {}),
    ...(tab?.index !== undefined ? { index: tab.index + 1 } : {}),
  });
}

async function installSearchRedirect(): Promise<void> {
  const origin = chrome.runtime.getURL("").replace(/\/$/u, "");
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [SEARCH_REDIRECT_RULE_ID],
    addRules: [searchRedirectRule(origin)],
  });
}

const OMNIBOX_LINK_DISPLAY_LENGTH = 72;

function shorten(text: string): string {
  return text.length > OMNIBOX_LINK_DISPLAY_LENGTH ? `${text.slice(0, OMNIBOX_LINK_DISPLAY_LENGTH - 1)}…` : text;
}

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/gu, (character) => `&#${character.charCodeAt(0)};`);
}

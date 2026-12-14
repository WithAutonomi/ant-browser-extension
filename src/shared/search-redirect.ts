import { STREAM_PATH_PREFIX } from "./constants.js";

/**
 * Chromium does not hand unknown schemes to extensions, so an `ant://` link
 * typed into the address bar becomes a search for that text. This rule
 * recognises such a search before its request leaves the browser and
 * redirects it to the file's own URL, which the browser shows or downloads.
 *
 * The pattern is RE2 (declarativeNetRequest's dialect) and also valid in
 * JavaScript, which lets the tests check it. It matches the query parameters
 * that common search engines use for the search text.
 */
export const SEARCH_QUERY_PARAMETERS = ["q", "query", "p", "text", "wd", "search_query", "searchTerm"] as const;

export const SEARCH_REDIRECT_PATTERN =
  `^https?://[^/?#]+/[^?#]*\\?(?:[^#]*&)?(?:${SEARCH_QUERY_PARAMETERS.join("|")})=` +
  // `ant://`, percent-encoded or not; then the link body up to the next parameter.
  "(?:ant|autonomi)(?::|%3[Aa])(?:/|%2[Ff])(?:/|%2[Ff])([^&#]+)" +
  // The substitution replaces only what matched, so consume the rest of the URL.
  ".*$";

export const SEARCH_REDIRECT_RULE_ID = 1;

/**
 * Build the dynamic rule; the file URL needs the extension's runtime ID. The
 * captured link body is still percent-encoded from the query string, which is
 * also how a file URL's path carries it.
 */
export function searchRedirectRule(extensionOrigin: string): chrome.declarativeNetRequest.Rule {
  return {
    id: SEARCH_REDIRECT_RULE_ID,
    priority: 1,
    action: {
      type: chrome.declarativeNetRequest.RuleActionType.REDIRECT,
      redirect: { regexSubstitution: `${extensionOrigin}${STREAM_PATH_PREFIX}\\1` },
    },
    condition: {
      regexFilter: SEARCH_REDIRECT_PATTERN,
      resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME],
    },
  };
}

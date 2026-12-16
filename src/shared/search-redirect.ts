import { ANT_LINK_PREFIX, STREAM_PATH_PREFIX, VIEWER_PAGE } from "./constants.js";

/**
 * When the browser searches for an `ant://` link typed in the address bar,
 * redirect the search to the extension before the request leaves the browser.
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
 * Use the runtime origin, including the installation-specific Firefox UUID.
 * Firefox opens its viewer directly and Chrome serves the file at /ant/.
 * Use literal rule values because Firefox lacks Chrome's runtime enum objects.
 */
export function searchRedirectRule(extensionOrigin: string): chrome.declarativeNetRequest.Rule {
  const path = extensionOrigin.startsWith("moz-extension:") ? `/${VIEWER_PAGE}#${ANT_LINK_PREFIX}` : STREAM_PATH_PREFIX;
  return {
    id: SEARCH_REDIRECT_RULE_ID,
    priority: 1,
    action: {
      type: "redirect" as chrome.declarativeNetRequest.RuleActionType,
      redirect: { regexSubstitution: `${extensionOrigin}${path}\\1` },
    },
    condition: {
      regexFilter: SEARCH_REDIRECT_PATTERN,
      resourceTypes: ["main_frame" as chrome.declarativeNetRequest.ResourceType],
    },
  };
}

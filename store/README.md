# Autonomi store update

Update the [existing Chrome Web Store item](https://chromewebstore.google.com/detail/autonomi/fagdbpnnkoeolafpoinopacegoljiedi) in the organisation's publisher dashboard. Keep its ID and distribution channel. Firefox updates go to [Autonomi on Mozilla Add-ons](https://addons.mozilla.org/firefox/addon/autonomi/) under the existing ID `autonomi@webex`. For an Edge Add-ons submission, check for an existing item in Partner Center first.

## Public description

Open files and websites from the Autonomi Network directly in your browser. Type ant, press Space, then paste an address. You can also follow ant:// links on web pages.

- View photos, play audio and video, open PDFs and text, or download files.
- Browse folders and websites. Sites open as static pages by default. You can choose to run scripts on a separate sandbox domain.
- Load Autonomi media embedded in ordinary web pages. Control automatic loading and the file size limit from the toolbar.
- Connect directly to storage nodes over WebRTC. The client verifies records as they arrive.

This experimental release supports Chromium 148+ and Firefox desktop 128+. Firefox loads a complete media file before playback. It requires no wallet, account or local daemon. Availability and loading times depend on the network.

The extension needs access across websites to find Autonomi links and embedded media. Automatic loading and background connections are enabled by default. Network peers can see your IP address. You can change both settings in the toolbar.

## What's new in 0.3.0

You can now open Autonomi content without running antd. If you installed antd just for this extension, you can stop it and disable its automatic startup. The update leaves installed software and downloaded files in place. Your automatic media loading preference carries over. Existing autonomi:// download links and embedded media are supported. Reload open pages after upgrading.

## Dashboard notes

- Use [welcome.png](welcome.png) for the 1280 × 800 screenshot, [promo.png](promo.png) for the 440 × 280 promotional tile and [the extension icon](../static/icons/icon-128.png) for the icon.
- Use [the public privacy policy](https://github.com/WithAutonomi/ant-browser-extension/blob/main/PRIVACY.md) in the store privacy field. Confirm the contact and disclosures with the publisher. Review the privacy form against the policy, including IP addresses, record requests, embedded content and optional site domain requests. Revisit the old daemon-based disclosures.
- The single purpose is to open and display Autonomi content in the browser.
- All-site access lets the content script find embedded Autonomi resources and handle links on arbitrary pages and in frames. It also lets redirects work across search providers.
- `declarativeNetRequestWithHostAccess` redirects matching top-level Autonomi searches to the local viewer. The browser evaluates the rule.
- Chromium uses `offscreen` for the WebRTC client shared by tabs. Firefox uses a persistent background page.
- `storage` saves local preferences and the upgrade notice.
- The extension packages its JavaScript and WebAssembly. WebAssembly runs the bundled network client. Static Autonomi pages cannot execute scripts. If the user opens a site in the sandbox, the browser loads a bootstrap page and service worker from a separate web origin. Site code has no extension APIs. The relay limits reads to that site's files. Describe this boundary in the remote code review field.

## Reviewer test

1. On Chromium 148+ or Firefox desktop 128+, allow network access, open the toolbar popup and wait for Mainnet. No credentials or daemon are needed.
2. Type `ant`, press Space, paste `711c7e20006ff3e0ac6c1f3063286a0c1a3e4c409642e8c526173fa60bb7078a` and press Enter. A dog photo should open. The first connection can take several seconds.
3. Click the Autonomi logo in the popup for the welcome screen. Toggle **Load in web pages** and reopen the popup to check persistence.

## Prepare the existing listings

Before the first update, replace the daemon-based descriptions, screenshots
and translated setup instructions in both dashboards. Review the privacy
disclosures and permission changes for each browser. Chrome now uses all-site
host access and drops downloads, downloads.open and alarms. Check Firefox's
`browsingActivity` data collection declaration and the consent prompt on upgrade.
Firefox 128–139 shows a dedicated tab before connecting. Check that declining
keeps it offline and **Network access** in the toolbar allows a new choice.
The two web-ext minimum-version warnings for `data_collection_permissions`
are expected because Firefox introduced this key in desktop 140 and Android 142.
The extension targets desktop Firefox.
The workflows update packages only. Listing text, privacy answers and screenshots stay in
the dashboards.

## Configure GitHub once

In **Settings → Environments**, create `store-publish`, limit deployments to
`main` and add a required reviewer. The reviewer should check the tag, target
stores and Chrome rollout shown on the workflow run. Add the following values
to that environment.

| Setting | Kind | Where to get it |
| --- | --- | --- |
| `CWS_PUBLISHER_ID` | Variable | Publisher account ID in the [Chrome dashboard](https://chrome.google.com/webstore/devconsole) |
| `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN` | Secrets | [Chrome Web Store API OAuth](https://developer.chrome.com/docs/webstore/using-api) for the publisher with the `chromewebstore` write scope |
| `WEB_EXT_API_KEY`, `WEB_EXT_API_SECRET` | Secrets | [Mozilla Add-ons API credentials](https://addons.mozilla.org/developers/addon/api/key/) for an author of the existing listing |

The Chrome item ID is fixed at `fagdbpnnkoeolafpoinopacegoljiedi`. The
publisher ID is a separate value. The v2 API accepts existing OAuth grants.

For signed Firefox test builds, put the two Mozilla secrets in the separate
`release` environment as well. Limit that environment to release tags and
restrict who can push `v*` tags. Without those secrets, RCs include the
unsigned Firefox ZIP only.

## Cut a release

1. Set the version in `package.json`, `package-lock.json` and `static/manifest.json`.
   Use the numeric manifest version shown below for release candidates.
2. Run `npm ci`, `npm run check`, `npm run e2e` and `npm run test:firefox`.
   Check the upgrade from 0.2.2 with automatic loading disabled, the notice,
   saved preferences, a legacy download and a sandboxed embed. Follow the
   [build instructions](../BUILD.md) to reproduce the store packages.
3. Commit the changes and push the matching tag on the reviewed commit.
   [Package Chromium and Firefox extensions](../.github/workflows/package.yml) checks the
   version, runs tests, builds the ZIPs and attaches them and the tracked
   source archive to a GitHub Release. Pull requests and manual package runs
   produce Actions artifacts only.

| Build | Tag | npm version | Manifest |
| --- | --- | --- | --- |
| Candidate | `v0.3.1-rc.1` | `0.3.1-rc.1` | `0.3.1.1` |
| Final | `v0.3.1` | `0.3.1` | `0.3.1` |

Only candidates go to Mozilla's unlisted signing channel. Install the signed
`.xpi` from the prerelease for testing. Use a fresh RC number each time.
Keep final versions unused until the listed submission. Test Chrome RCs
unpacked so the fourth version component does not interfere with updates.

## Submit for review

Use **Actions → [Publish to stores](../.github/workflows/publish.yml) → Run workflow**
on `main`. Choose an existing final tag and select `chrome`, `firefox` or `both`.
Approve the deployment in `store-publish`. The job verifies and submits the
selected GitHub Release assets. A tag push alone never submits a public update.

- **Chrome** uses `autonomi-<version>.zip`. The default choice, `staged`,
  submits for review and waits for you to publish from the dashboard after
  approval. Choose `default` to roll out on approval. [Chrome's v2 API](https://developer.chrome.com/docs/webstore/using-api)
  uses the listing's existing visibility. Staging does not distribute a build to trusted testers.
- **Firefox** uses `autonomi-<version>-firefox.zip` and sends
  `autonomi-<version>-source.zip` in the same [listed version submission](https://mozilla.github.io/addons-server/topics/api/addons#version-sources).
  The Chrome rollout choice has no effect on Firefox.
- **Both** checks both sets of files and settings before submitting Chrome,
  then Firefox. If one submission succeeds and the other fails, check both
  dashboards and retry only the outstanding store. If Mozilla already accepted
  a version, check its source attachment before attempting another upload.

A successful workflow means the stores accepted the submissions. Review and
availability can take longer. The existing `v0.3.0` release contains only a
Chrome ZIP. Choose a newer release containing both Firefox and source ZIPs
for Mozilla.

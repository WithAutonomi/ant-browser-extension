# Autonomi store update

Update the [existing Chrome Web Store item](https://chromewebstore.google.com/detail/autonomi/fagdbpnnkoeolafpoinopacegoljiedi) in the organisation's publisher dashboard. Keep its ID and distribution channel. For an Edge Add-ons submission, check for an existing item in Partner Center first.

## Public description

Open files and websites from the Autonomi Network directly in your browser. Type ant, press Space, then paste an address. You can also follow ant:// links on web pages.

- View photos, play audio and video, open PDFs and text, or download files.
- Browse folders and websites. Sites open as static pages by default. You can choose to run scripts on a separate sandbox domain.
- Load Autonomi media embedded in ordinary web pages. Control automatic loading and the file size limit from the toolbar.
- Connect directly to storage nodes over WebRTC. The client verifies records as they arrive.

This experimental release supports reading files on Chromium 148 and newer. It requires no wallet, account or local daemon. Availability and loading times depend on the network.

The extension needs access across websites to find Autonomi links and embedded media. Automatic loading and background connections are enabled by default. Network peers can see your IP address. You can change both settings in the toolbar.

## What's new in 0.3.0

You can now open Autonomi content without running antd. If you installed antd just for this extension, you can stop it and disable its automatic startup. The update leaves installed software and downloaded files in place. Your automatic media loading preference carries over. Existing autonomi:// download links and embedded media are supported. Reload open pages after upgrading.

## Dashboard notes

- Use [welcome.png](welcome.png) for the 1280 × 800 screenshot, [promo.png](promo.png) for the 440 × 280 promotional tile and [the extension icon](../static/icons/icon-128.png) for the icon.
- Use [the public privacy policy](https://github.com/WithAutonomi/ant-browser-extension/blob/main/PRIVACY.md) in the store privacy field. Confirm the contact and disclosures with the publisher. Review the privacy form against the policy, including IP addresses, record requests, embedded content and optional site domain requests. Revisit the old daemon-based disclosures.
- The single purpose is to open and display Autonomi content in the browser.
- All-site access lets the content script find embedded Autonomi resources and handle links on arbitrary pages and in frames. It also lets redirects work across search providers.
- `declarativeNetRequestWithHostAccess` redirects matching top-level Autonomi searches to the local viewer. The browser evaluates the rule.
- `offscreen` hosts the WebRTC client shared by tabs. Extension service workers lack RTCPeerConnection.
- `storage` saves local preferences and the upgrade notice.
- The extension packages its JavaScript and WebAssembly. WebAssembly runs the bundled network client. Static Autonomi pages cannot execute scripts. If the user opens a site in the sandbox, the browser loads a bootstrap page and service worker from a separate web origin. Site code has no extension APIs. The relay limits reads to that site's files. Describe this boundary in the remote code review field.

## Reviewer test

1. On Chromium 148 or newer, open the toolbar popup and wait for Mainnet. No credentials or daemon are needed.
2. Type `ant`, press Space, paste `711c7e20006ff3e0ac6c1f3063286a0c1a3e4c409642e8c526173fa60bb7078a` and press Enter. A dog photo should open. The first connection can take several seconds.
3. Click the Autonomi logo in the popup for the welcome screen. Toggle **Load in web pages** and reopen the popup to check persistence.

## Release checklist

1. Run `npm ci`, `npm run check`, `npm run e2e` and `npm run package` from the repository root. Packaging uses zip and unzip. Upload only `autonomi-0.3.0.zip`. The separate site domain build stays out of the extension.
2. Test an upgrade from 0.2.2 with automatic loading disabled. Check the notice, the preference, a legacy download and a sandboxed embed. Compare permission warnings on the target browsers. The old content script already matched all sites. The new host permission expands beyond loopback, while the downloads, downloads.open and alarms permissions are gone.
3. In the [developer dashboard](https://chrome.google.com/webstore/devconsole), select item `fagdbpnnkoeolafpoinopacegoljiedi`, then **Package → Upload new package**. Confirm the displayed version, replace obsolete screenshots and copy, check translated listings for old setup instructions and submit for review. Choose deferred publication if the release needs coordination.
4. For subsequent releases, update the package version and manifest, then use a matching version tag such as `v0.3.0`. GitHub Actions also runs on pull requests and manual dispatch. Download the chromium-extension artifact and extract the inner versioned ZIP. The workflow never publishes to a store.

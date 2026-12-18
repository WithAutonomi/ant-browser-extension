# Autonomi `ant://` support for Chromium and Firefox

A desktop extension for Firefox, Chrome, Edge, Brave and other Chromium browsers that
reads files straight from Autonomi storage nodes over WebRTC. There is no
gateway, bridge, local daemon, or web app in between. It is built on
[`@withautonomi/ant-browser-sdk`](https://www.npmjs.com/package/@withautonomi/ant-browser-sdk),
which bundles the shared Rust client as WebAssembly and verifies every record
it fetches.

- **Address bar:** type `ant://<address>`, or use the
  `ant` keyword (`ant`, space, then the address). The file opens as any other
  file would: images, video, audio, PDFs, and text in the browser's own viewer
  and player; anything else as a download.
- **File lists** — Search by name or path, then click a file to open it or its
  download icon to save it.
- **Websites:** an address that holds a manifest with an `index.html` at its
  top opens as the site, with its pages, stylesheets, fonts, images and media
  served from the network. A site's scripts run in a sandbox, on an address
  of the site's own.
- **Web pages:** `<img src="ant://…">`, `<video>`, `<audio>`, `<source>`,
  `srcset`, `poster`, `<track>`, `<iframe>`, and icon or stylesheet `<link>`s
  load their content from the network. Clicking an `<a href="ant://…">` link
  opens the file the same way.

> [!WARNING]
> Experimental, like the SDK and the direct-browser protocol it uses. It reads
> files only; it has no wallet and cannot upload.

## Install

Use Node.js 20.19 or newer and run `npm ci` once. The two builds can coexist.

| Browser | Build | Load locally |
| --- | --- | --- |
| Chromium 148+ | `npm run build` | Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select `dist/`. |
| Firefox desktop 128+ | `npm run build:firefox` | Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `dist-firefox/manifest.json`. |

Firefox removes [temporary add-ons](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)
on restart. The Firefox ZIP is unsigned. Standard Firefox requires
[Mozilla signing](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)
for a permanent installation.

In either browser, type `ant`, press Space, then paste an address or an
`ant://` link. This shortcut works even when the browser treats an unknown
scheme as an external protocol or uses an unsupported search provider.

### Firefox differences

Firefox 128–139 opens a **Network access** tab on first use or upgrade from
the daemon extension. Choose **Allow** to load content or **Decline** to
stay offline. You can change this choice from the toolbar. Firefox 140+
uses [Firefox’s built-in consent prompt](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/).
An earlier refusal still applies after you update Firefox.

Firefox opens files in `viewer.html`. The viewer shows progress as it reads
verified blocks. Playback, seeking and saving become available once the whole
file has loaded. Large files can take time and need space for the full file.
Embedded videos use the page's own player and follow the same **Page file
limit** as audio and images (256 MB by default). Direct links are independent
of that limit.

Static sites open in a scriptless frame. The viewer resolves links, images,
media, external stylesheets and their local `url()` references against the
site. The page file limit applies to these assets. Pages larger than 4 MiB
open as text. Use **Open in sandbox** for a site that needs scripts or full
web server behavior. The same script settings and site domain apply in both
browsers.

## Upgrading from 0.2.2

The browser connects directly to Autonomi. If you installed antd only for this
extension, you can stop it and disable its automatic startup. The update
preserves the inline loading setting. Reload existing tabs after updating.

Legacy `autonomi://` links still download files on click. Images, video and
audio can use `data-ant-src`, and `data-ant-embed` creates a sandboxed frame.
The client detects content types and download names itself. It ignores
legacy MIME and filename hints. Use `ant://` and standard HTML attributes
for new pages.

See the [privacy policy](PRIVACY.md), [reproducible build instructions](BUILD.md)
and [store release guide](store/README.md).

## Example site

[`examples/gallery/`](examples/gallery/index.html) is a demo page in the
Autonomi brand: an ordinary static page with no scripts, whose video, photo,
audio, document, and download links are all `ant://` links to files on
mainnet, the same files and manifests as try.autonomi.com's demo. Its video
streams on Chromium and loads before playback on Firefox. The page styles
its loading placeholders and "extension active" status with `data-ant-state` alone.

Each of its links carries a manifest (`ant://<base64 manifest>`), which holds
the file's DataMap and name. A plain `ant://<address>` first has to look up
the DataMap on the network; with a connected client that made Lucky's photo
take 4.9 to 8.9 s, against 2.9 to 6.4 s with the manifest in the link.

```bash
npm run dev -- --example   # build, open a browser with the extension, and load the page
npm run example            # or only serve it at http://127.0.0.1:8080 (PORT to change)
```

Open it over HTTP. Chromium runs content scripts on `file://` pages only
after **Allow access to file URLs** is turned on for the extension.

## Websites

A website is a folder of pages, stylesheets, images and fonts with an
`index.html` (or `index.htm`) at its top. Publish one with the ant CLI: upload
its files and write their manifest, then upload the manifest as an ordinary
public file.

```bash
ant manifest create ./site --public   # uploads the files and writes site.ant
ant file upload site.ant --public     # prints the site's address
```

Nothing marks the manifest as a website, and the ant CLI and client know no
websites. It is this extension that opens an address as a site, as a web
server serves a folder: when the file there is a manifest whose top has an
`index.html`, or else an `index.htm`.

A single HTML file is a website too, of one page. Upload it as a public file
(`ant file upload page.html --public`) and its address opens as that page.
The extension tells by the file's first bytes: `<!doctype html>` or `<html`.

A manifest with no index page at its top is not a website. Its address opens
as the list of its files, as a web server lists a folder that has no index,
and `ant://<address>/<path>` is the file the manifest lists under that path.
Each one opens as a file, so an HTML file among them is shown as text. A
manifest of exactly one file opens as that file.

On Chromium, opening `ant://<address>` then shows the site at
`chrome-extension://<id>/ant/<address>/`, and each page at its own path below
it, so links between pages work as they do on any web server:

- Relative links, and links from the site's root such as `/style.css`.
- A folder shows its index: `guide/` serves `guide/index.html` (or its
  `index.htm`), and `guide` redirects there.
- `ant://` links in a page open other files and sites, and `ant://` images and
  media load.
- Video and audio stream with seeking.
- `ant://<address>/<path>` typed into the address bar opens that page.
- After the address of a file that is neither a website nor a manifest, the
  path only names the file: `ant://<address>/photo.jpg` is the file at the
  address, shown and saved as `photo.jpg`. For a one-page site,
  `ant://<address>/home.html` opens the page.
- A download of the address (`?download=1`) is the manifest file itself, and
  so is the address loaded by a web page, as in `<img src="ant://<address>">`.

Shown this way, sites are static. Their pages run no script and load nothing
from outside the site and the network (see [Security model](#security-model)),
so single-page applications do not work. A site runs its scripts when it opens
in the script sandbox instead. A page that has scripts says so: the extension
puts a message in a strip above the page, which can be closed. The strip is
not part of the page: it spans the top of the window, the page starts below
it, and it scrolls away with the top of the page. With the sandbox in use,
the message has a link that opens the page there; otherwise it gives the
steps to switch scripts on, with a link to the settings.

### Websites that run scripts

Experimental. A script runs with the powers of the address it is loaded from,
and everything the extension serves has the extension's own address, so a
site's scripts cannot run there. They run in the script sandbox instead: the
website opens at `https://<address>.<site domain>/`, where the browser gives
it an address of its own. Its scripts run as that site, and each site has
separate storage. The address is written in base32, which fits in one
subdomain label. The **site domain** is `autonomi-sandbox.com` unless the
popup (Website scripts) names another.

Two settings decide when a site opens there:

- **Run website scripts** allows the sandbox. A website still opens as the
  static page first, and the message at its top has an **Open in sandbox**
  link when the page has scripts.
- **Open sandbox automatically** (off at first) skips the static page: a
  website opens in the sandbox straight away.

The site domain serves the same two static files on every subdomain: a
bootstrap page and a service worker ([`site-domain/`](site-domain/index.html),
[`src/site-worker/`](src/site-worker/main.ts); `npm run build` writes both to
`dist-site-domain/`). The worker answers every request for its site with files
this extension fetches and verifies; they reach it through the extension's
content script in the site's pages. Site content never passes through the
domain.

- Turn **Run website scripts** off and websites are only the static pages
  above.
- A site loads only itself: its pages fetch nothing from another server, and
  no other website can frame it. That is not a seal against a site's own
  scripts, which can still send the tab to another address or open a WebRTC
  connection.
- Nothing is asked of the site domain until a website opens in the sandbox.
  From then on it sees the address of each website you open there, with the
  path of the first page you open, on the first visit and when the browser
  checks the worker for updates, and it could serve a different worker. Set
  another domain only if you trust it.
- Until the site domain is on the Public Suffix List, websites there are
  separate origins of one site: their storage and files are apart, but a
  script can set a cookie for the whole domain that the other websites, and
  the domain, can read.

The files `autonomi-sandbox.com` serves, and a script that serves the same
sandbox on localhost, are in the
[autonomi-sandbox](https://github.com/mickvandijke/autonomi-sandbox)
repository. To try a worker built here, serve this repository's build with
that script, set the site domain to `localhost:8791`, and use a site's **Open
in sandbox** link:

```bash
npm run build
node ../autonomi-sandbox/serve.mjs dist-site-domain   # every http://<address>.localhost:8791/ (PORT to change); lists each request it gets
```

[`examples/website/`](examples/website/index.html) is a small site in the
Autonomi brand to publish and open this way. Like the gallery page, it shows a
video, a photo, a sound and a document from mainnet through `ant://` links, and
links a PDF, the video and a large download. Its script
panel runs when the site opens in the sandbox; shown as a static page, the
panel says that scripts are off.

## Link forms

| Form | Meaning |
| --- | --- |
| `ant://<64 hex characters>` | A public file, by the address of its DataMap |
| `ant://<base64 manifest>` | The bytes of a `.ant` manifest of one or more files, written as the link. Each file is a public address or an embedded DataMap, which gives a private file its name |
| `ant://<base64 manifest>#<path>` | One file of that manifest, chosen by path or name |
| `ant://<64 hex characters>` | When the file there is a manifest: the website it holds, or else the list of its files |
| `ant://<64 hex characters>/<path>` | A page of the website at that address, or a file of the manifest there; after the address of any other file, the path is the file's name |
| `ant://<base64 DataMap>` or `ant://<hex DataMap>` | A private file, by the bytes of its DataMap (a `.datamap` file) written as the link. The file has no name; a manifest that embeds the DataMap gives it one |

A manifest with several files opens as a list, whether the link carries it or
names the address it is stored at.

Either base64 alphabet is read (`-_` or `+/`), with or without `=` padding,
and hex works too. The extension tells a manifest from a DataMap by the
manifest's first four bytes.

The ant CLI and SDK write a manifest link as `ant://manifest/<base64url>`
(`ant manifest link`, `createManifest()`). The extension does not open that
form: drop the `manifest/` and the rest is the link it opens. The base64 forms
are the extension's own, so other Autonomi tools do not read them. Anyone who has a DataMap link can
read the file, as with the `.datamap` file itself.

## How it works

The browsers share the SDK, WebAssembly, network host, message protocol,
settings and manifest reader. Firefox uses a persistent Manifest V2
background page to host the WebRTC client, which keeps **Stay connected**
working between requests. The browser's structured clone messaging carries
the verified bytes to the viewer and content scripts. Firefox uses its own
`moz-extension://` viewer URL for clicks, the address bar and search redirects.
Firefox builds previews and downloads from exact reads and skips playback
probes. Both browsers use the SDK's standard WebRTC limits and cache sizes.
Concurrent requests to open the same file share an opening deadline. Once
the file is open, each exact read gets its own deadline, even when it joins
a queued download.

Both browsers retry transient connection failures and share one replacement
client if the SDK closes. The viewer can retry once when the connection
returns. It checks the original bootstrap address before retrying. Changing
networks interrupts open responses so the next block cannot come from a
different network. Reopen the link to use the new network.

For sandboxed sites, the site worker can reconnect through another open page
if its message port closes. Both the extension and the site worker must be
updated to prevent a response from continuing across networks. Older workers
remain compatible with the original protocol.

Chromium uses Manifest V3 and splits the same work between two contexts.

```
 address bar ──► search redirect / omnibox ──► chrome-extension://<id>/ant/…
                                                   │ the file, shown or downloaded
 web page ──► content script ──┐                   ▼
                               ├──► background service worker
 link form ────────────────────┘     (relay, Range responses for /ant/…)
                                          │ runtime messages
                                          ▼
                              offscreen document: one AutonomiClient
                                          │ WebRTC Direct
                                          ▼
                                 Autonomi storage nodes
```

- **One network client.** Service workers have no `RTCPeerConnection`, so the
  client lives in an [offscreen document](https://developer.chrome.com/docs/extensions/reference/api/offscreen)
  (reason `WEB_RTC`). Every tab shares it, along with its open readers and
  verified records. It connects to mainnet with the SDK's certificate-pinned
  seeds as the browser starts, or as the extension is installed, updated or
  enabled again, and stays connected: a client that has just
  connected is still reaching the rest of the network, and its first lookup
  took 4 to 7 s in testing against about 2 s a few seconds later. Turn off
  **Stay connected** in the popup to connect on first use instead and
  disconnect after 10 minutes without work.
- **Open files.** A file is open only while it is used. Images, text, PDFs,
  downloads, and page resources close 3 seconds after their last read (one
  load makes several requests in quick succession). Video and audio opened in
  a tab stay open while that tab shows them, so the player can pause, seek,
  and resume without the file being looked up again; the extension checks
  every 15 seconds which of those tabs are still open. Loading a file again
  later opens it afresh. The SDK's own chunk cache (32 MiB, shared by the
  client) still serves recently fetched chunks; reload the extension to empty
  it.
- **Streaming with byte ranges.** The service worker answers
  `chrome-extension://<id>/ant/<link>` requests with HTTP range responses built
  from random-access reads. Opened in a tab, that URL is the file itself:
  Chrome's own player seeks in video and audio, and files Chrome cannot show
  go to its download manager, which writes large files to disk without holding
  them in memory. Text of any kind is shown as plain text, except an HTML
  file opened by its own address, which is a one-page website. A manifest with
  several files, in the link or stored at its address, opens a list of them
  instead; the extension's `viewer.html`
  page is only for that list, the welcome page, and links that cannot be opened.
- **Media playback.** The SDK 0.2.0 reader checks the header and index,
  including a bounded search for large MP4 indexes. A video or audio read
  can finish at a chunk boundary. The next read starts at the first byte
  still owed to the player. Downloads and HEAD requests skip these probes.
  When a player seeks or cancels a response, the extension identifies the
  affected read so the SDK can stop work once nobody else needs the bytes.
  If that message is lost, the host deadline still bounds the read. Closing
  the last player releases stalled probes after the reader grace period.
- **Address bar.** Chromium does not let extensions register new URL schemes, so
  `ant://…` typed into the address bar becomes a search. A
  `declarativeNetRequest` rule recognises that search on common engines (Google,
  Bing, DuckDuckGo, Yahoo, Startpage, Yandex, Baidu, and others using `q`,
  `query`, `p`, `text`, or `wd`) and redirects it to the file's URL before the
  request leaves the browser. The `ant` keyword skips the search engine
  entirely.
- **Page resources.** A content script watches the DOM for `ant://` URLs in
  resource attributes, fetches each file through the shared client, and
  replaces the URL with a `blob:` URL of the verified content. Files are fetched
  once per page and shared between elements. All of a file's records are
  requested at once, and its type is detected from the bytes as they arrive.
  Smaller files go first: while they load, a large file gets one read at a
  time, so a video does not hold up the images around it.
- **Messaging.** The extension opts into structured-clone message serialization
  (`"message_serialization": "structured_clone"`, Chrome 148), so file bytes
  cross between contexts as byte arrays rather than JSON.

## For page authors

```html
<img src="ant://134e4537ad1b2e29f0dc48f8e025a560989e91055ebf1c66bca2208ca8bba889" alt="…">
<video controls src="ant://<base64 manifest>#clip.mp4"></video>
<a href="ant://<base64 manifest>">Download the dataset</a>
```

- Each element the extension handles gets `data-ant-state="loading"`, then
  `"loaded"` or `"error"`. Failures also set `data-ant-error`. An element with
  several `ant://` attributes, such as `<video src poster>`, is loading until
  all of them are done, and failed if any of them failed. Use them to
  style placeholders or fall back to another source. Do not rely on the
  element's `error` event: the browser can report the original `ant://` URL
  as failed before the extension replaces it.
- Your Content Security Policy must allow `blob:` for the relevant directive
  (`img-src`, `media-src`, ...), as for any client-generated media.
- `<iframe src="ant://…">` gets a `sandbox` attribute if it has none, because a
  `blob:` URL would otherwise give network content your page's origin.
- On Chromium, `<video src="ant://…">`, or a `<video>` whose `<source>` is an `ant://` link,
  streams with seeking, like a video on try.autonomi.com, at any size. A web
  page cannot stream from an extension (Chrome passes only the extension's own
  pages to its service worker), so the extension plays the video in a frame of
  its player page, `iframe[data-ant-player]`, inserted where the video was. The
  frame takes the video's `class`, `style`, `width`, `height`, and playback
  attributes (`controls`, `autoplay`, `muted`, `loop`, `playsinline`,
  `preload`, `poster`, `controlslist`), fills its container's width, and takes
  the video's own aspect ratio. Style it through a class: CSS written for the
  `video` element does not reach it. The `<video>` stays in the page, hidden,
  so references to it still work, but it does not play; scripts that control
  playback do not reach the frame.
- Other page resources, including `<audio>` and all Firefox embeds, load whole
  up to the limit set in the popup (256 MB by default). Larger files fail
  with `data-ant-error`. Use a direct link for those files.
- Text in an `<iframe>`, such as Markdown, is shown as plain text; HTML
  renders in the frame's sandbox.
- Scripts (`<script src="ant://…">`), CSS `url(ant://…)`, and `fetch("ant://…")`
  are not supported.

## Security model

- The extension uses the SDK's mainnet profile: seeds whose WebRTC
  certificates and ML-DSA node identities are pinned. Records are verified
  against their content addresses before use.
- Network content never runs as extension code. Responses under `/ant/` carry
  a `sandbox` Content Security Policy, with two exceptions that run no page
  script: PDFs, which Chrome's viewer will not render sandboxed, and audio and
  video, whose built-in player must keep the extension's origin to request
  byte ranges (they get a policy that loads only media). HTML, XML, SVG, and
  script types are served as plain text when opened as documents, so they
  never reach those exceptions. The pages of a website, a one-page website
  included, are the one case where HTML is shown as a page, under the
  website policy below. Requests from script or worker destinations
  are refused.
- A website's pages are a further exception to the sandbox: their stylesheets,
  fonts, images and media are served by this extension, and a sandboxed page's
  opaque origin would bypass it. They keep the extension's origin under a
  policy that allows no script, plugin, form or worker, loads only from the
  extension, and frames only network content. No page may frame the
  extension's own pages except the player and the viewer, which any web page
  can already load, and the settings and network host refuse to run in a
  frame. Links that leave the site send no referrer. A file is
  treated as a website only when its first bytes are the manifest header, it
  is at most 16 MiB, and it decodes as a manifest with an `index.html` or
  `index.htm` at its top. Nothing else about an address is read to decide.
  Nothing in a manifest says it is a website, so a set of files that has such
  a page opens as one; a download of the address is still the manifest file.
  The files of a manifest without one are each served as a file, sandboxed
  like any other, and never as a page of a site.
- The one thing the extension adds to a website's static page is a notice
  that its scripts are not running, on pages that have scripts and are opened
  in a tab. It is plain HTML in a shadow root, with no script and nothing
  loaded. Its links open the extension's settings in a new tab, with the
  Website scripts group open and no setting changed, and, when the sandbox is
  in use, the same page on the site domain.
- In the sandbox, a website runs its scripts on the site's own origin on the
  site domain, never on the extension's. Its pages have no extension API. Its
  service worker reaches the extension only through the content script, which
  answers two requests and nothing else: open a file of the site its origin
  names, and read bytes of a file so opened. It has no way to ask for another
  site's files, settings, or anything the extension stores. The worker's
  responses carry a policy that loads only from the site.
- The site domain is trusted, and the built-in one is `autonomi-sandbox.com`.
  Whoever serves its bootstrap page and worker, which is its owner and the
  host it runs on, runs code on every site subdomain: they could change what
  a site shows and read what a site keeps in its storage, though they get no
  more from the extension than the site's own public files. They also see
  which site addresses are opened, in DNS, TLS and their request logs. None
  of this starts until a website opens in the sandbox, which with the
  settings as installed takes a click on **Open in sandbox**.
- Settings can point the extension at a custom network through one bootstrap
  multiaddress. Use only an address from a source you trust: it pins the node's
  certificate and identity.
- Both browsers expose `viewer.html` so web links and search redirects work.
  Chromium also exposes `player.html` and `/ant/*`. Firefox shows individual
  active documents as plain text. Its static site frame blocks scripts, forms,
  and remote subresources. The viewer supplies verified assets as blob URLs.
- Permissions: `<all_urls>` for the content script and the search redirect,
  `storage` for settings, and `declarativeNetRequestWithHostAccess` for the
  redirect. Only Chromium needs `offscreen` for the network host. Firefox
  declares `browsingActivity` because network peers see requested record IDs
  and the optional sandbox domain sees site addresses and initial paths.
  See [Privacy](PRIVACY.md).

## Limitations

- When you type `ant://…`, Chrome may send the text to your search engine's
  suggestion service before you press Enter. The page request itself is
  redirected before it is sent. Use the `ant` keyword to avoid suggestions.
- Page `<audio>` elements receive the whole file before playback, within the
  size limit. On Chromium, videos stream in a player frame, which page scripts cannot
  control.
- Sites whose Content Security Policy blocks `blob:` URLs cannot show
  `ant://` resources.
- The address bar shows the extension URL after opening an `ant://` link.
- A file opened by its address has no name, so the SDK names it
  `public-file-<address>.bin`; downloads replace `.bin` with the extension of
  the detected type. A link that carries a manifest gives the real name.
- Websites shown inside the extension run no script. On Chromium, pages larger than
  4 MiB are served without rewriting, so their root-relative and `ant://`
  links do not work and they get no notice about their scripts.
- On a site domain, a file stays open only while it is read, so a video that
  was paused is looked up again when it resumes. With **Run website scripts**
  off, a site link opened for the first time still loads the domain's
  bootstrap page before it returns to the static page.
- Manifest entries' recorded SHA-256 is not checked, because the extension
  reads through range readers. Records are still verified by the core.

## Development

```bash
npm run dev        # Build, watch, and reload the extension in Chromium
npm run build      # Bundle Chromium into dist/
npm run build:firefox # Bundle Firefox into dist-firefox/
npm run build:all  # Build both release directories without source maps
npm run clean      # Remove generated build directories
npm run size       # Check both builds against the bundle size limits
npm run lint       # Check the extension TypeScript with Oxlint
npm run watch:firefox # Rebuild Firefox on change, then use Reload in about:debugging
npm run watch      # Rebuild on change only; reload the extension yourself
npm run typecheck  # Pages (DOM) and the service worker (WebWorker)
npm test           # Unit tests
npm run check      # Lint, typecheck, unit tests, both browser builds and size checks
npm run test:ui    # Build and test the popup and file list in Chromium with local data
npm run test:firefox # Test clicks, file lists, settings and redirects in Firefox (Node 22+)
npm run test:firefox -- --legacy # Use Marionette to install on Firefox 128 and test consent
npm run test:firefox -- --live # Also check a mainnet embed, download and preview
npm run test:firefox -- --sandbox # Test the published static site and script sandbox
npm run e2e        # Run Chromium UI checks, simulate an upgrade, then test against mainnet
npm run e2e:sandbox # Check the published example site on autonomi-sandbox.com
npm run e2e:sandbox -- --local-worker # Same live files with the locally built sandbox worker
node scripts/sdk-ranges.mjs # Compare concurrent and sequential reads without the extension
npm run package    # Build autonomi-<version>.zip (requires zip and unzip)
npm run package:firefox # Build autonomi-<version>-firefox.zip
```

The Firefox test starts desktop Firefox with a disposable profile and installs
the unpacked add-on through WebDriver BiDi. Set `FIREFOX_PATH` to the Firefox
executable if it is outside `/Applications/Firefox.app` on macOS or absent
from `PATH` elsewhere. The test allows WebDriver to inspect extension pages
only in this process. The default checks use local fixtures, though the
extension still connects to mainnet at startup.

`npm run dev` opens a browser with the extension loaded and the welcome page in
the first tab; `npm run dev -- ant://<address>` opens that file instead. After each
change to `src/` or `static/` it rebuilds, reloads the extension, reopens the
extension's tabs (Chrome closes them on reload), and refreshes open web pages so
they get the new content script. A build error leaves the running version in
place. The browser profile is kept in `.dev-profile/` between runs; delete it
for a clean start, or set `ANT_DEV_PROFILE` to use another folder.

`npm run dev` and `npm run e2e` load the extension through the DevTools
Protocol, because branded Chrome ignores `--load-extension`. They use Chrome for
Testing when Playwright has installed it (`npx playwright install chromium`),
otherwise your installed Google Chrome, or the browser at `CHROME_PATH`. For
`e2e`, set `ANT_E2E_ADDRESS` to test another public file, `ANT_E2E_IMAGE` for
another small public image, and `HEADED=1` to watch.

To investigate slow seeks, run `node scripts/sdk-ranges.mjs` on each network
with the same browser and no other active downloads. Each run opens a fresh
SDK client, reads the first 4 KiB, then the head and tail, then 1 MiB at the
midpoint of the public video. Pass `parallel` or `serial` to run only one
head and tail ordering. `CHROME_PATH` and `ANT_E2E_ADDRESS` also work here.
The output includes timings in milliseconds and WebRTC connection counts.
Open connections include pending dials and may share peers. Received bytes
include discovery and speculative traffic, so an increase alone cannot
confirm that a particular read is progressing.

```
src/
  background/  service worker: offscreen lifecycle, request relay, /ant/ range responses, omnibox, redirect rule
  firefox/     Firefox background page, file previews, downloads and static websites
  offscreen/   shared network host and Chromium offscreen entry point
  content/     page resources and link clicks
  viewer/      the welcome page, manifest file lists, and link errors
  popup/       network status and settings
  player/      streams a page's ant:// video inside an extension frame
  site-worker/ the service worker the site domain serves for every website (not part of the extension)
  shared/      link grammar, website paths, site domains, message protocol, ranges, content types, settings
site-domain/   the bootstrap page the site domain serves on every subdomain
static/        manifest, HTML/CSS, Autonomi icons, and bundled fonts
scripts/       build, dev loop, browser launcher, example server, icon rendering, end-to-end test
examples/      a page built from ant:// resources (gallery/) and a static website to publish (website/)
```

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), like
the SDK. The bundled WebAssembly's third-party notices are shipped in
`dist/wasm/`.

The pages use the Autonomi brand as try.autonomi.com does. The Autonomi logo
and mark (`static/icons/`) are Autonomi's trademarks and are not covered by
the licenses above; `npm run icons` renders the extension icons from the mark.
Inter and IBM Plex Mono are bundled under the SIL Open Font License 1.1; their
licenses are in `static/fonts/` (and the example's in
`examples/gallery/assets/fonts/`). The brand's display faces, Method and FK
Roman Standard, are proprietary and are not bundled.

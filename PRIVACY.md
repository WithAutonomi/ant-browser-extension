# Autonomi browser extension privacy policy

Version 0.3.0 · 14 December 2026

Autonomi reads files and websites from the Autonomi Network. You can use it without an account or wallet. The extension has no advertising, analytics or tracking service. We do not sell personal data or use browsing activity for advertising.

## What happens when you browse

The extension checks links and resource attributes in web pages and frames for Autonomi addresses. It processes matching clicks and uses a browser rule to redirect searches beginning with an Autonomi link. It does not send the surrounding page or your search history to Autonomi. Your browser may send address bar suggestions to your search provider. To avoid this, type `ant`, press Space, then paste the address.

With **Load in web pages** enabled, a page can trigger network requests for embedded resources as it loads. The page can access the content the extension makes available to it. Turn this setting off to prevent automatic loading. You can still open links yourself.

## Network connections

The extension connects directly to bootstrap and storage nodes using WebRTC. Peers can see your network IP address, connection timing and the record identifiers they receive. These identifiers may reveal which public files you access. The extension requests records to find, verify and assemble files. Node operators control any logs they keep. A custom network uses the bootstrap address you supply.

On Firefox desktop 128–139, Autonomi asks before connecting and saves your choice in local extension storage. If you decline or close the prompt, it stays offline. Use **Network access** in the toolbar to allow or revoke access. Firefox 140 and later provides its own permission prompt. An earlier refusal remains in effect when you upgrade Firefox.

**Stay connected** is on by default. Connections can start when your browser starts or the extension loads, including after an update. Turn it off to connect on demand and disconnect after ten idle minutes.

## Websites with scripts

By default, sites open as static pages. Opening a site in the script sandbox contacts a subdomain of `autonomi-sandbox.com` or the domain you selected. The domain operator can see your IP address, the site address and the initial request path. The browser may contact it again to update the service worker. The operator supplies the page and worker, so use only a domain you trust.

Site scripts can use browser storage, set cookies, navigate or make WebRTC connections. Some cookies can be shared across subdomains. Turn off **Run website scripts** to use static pages only. Clear site data in your browser to remove cookies, site storage and service workers.

## Storage and deletion

The extension keeps settings and the upgrade notice preference in local extension storage. Older daemon settings may remain until you save new settings. The network client caches file data in memory while running. The extension maintains no separate browsing history. Removing the extension clears its local storage. Browser history, downloaded files, site data and a previously installed antd daemon are managed separately.

## Contact

For privacy questions or requests, email [legal@autonomi.com](mailto:legal@autonomi.com).

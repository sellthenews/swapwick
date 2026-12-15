# Register Swapwick as a Xaman xApp

Swapwick already detects the Xaman webview. The public app URL is:

`https://swapwick.com/?xapp=1`

Xaman appends `xAppToken` when it opens that URL. A browser with `?xapp=1`, a `xAppToken` query, or a `xumm/xapp` user agent uses the same layout.

The page uses the Xumm SDK already shipped at `public/vendor/xumm-1.8.1.min.js` (MIT). It does not load `xumm-xapp-sdk` separately. Signing inside the webview calls `xapp.openSignRequest`. XRPScan links call `xapp.openBrowser`.

## Console fields

Open the [Xaman Developer Console](https://apps.xumm.dev) with the same Xumm application that provides `VITE_XAMAN_API_KEY` (a public API key only; never the API secret).

| Field | Value |
| --- | --- |
| App name | Swapwick |
| Description | Full-screen XRPL / Xahau chart, DEX, and watch-wallet PnL. |
| Icon | `public/icons/icon-512.png` (512×512 PNG of the cyan S on black). Upload that file. |
| xApp URL | `https://swapwick.com/?xapp=1` |
| Origin / allowed URL | `https://swapwick.com` |
| Permissions | Sign requests created by this app. Read the opening account from the one-time token. No secret keys, no destination tag required. |
| Networks | XRPL mainnet and Xahau. |

Save, then open the xApp from Xaman on a phone. The account should fill Watch Wallet without a Connect button. Trade, Chart, Tokens, Favourites, and Activity sit on the bottom tab bar.

## Requirement map

Checked against the Xaman xApp requirements and the publishing review notes.

| Requirement | How Swapwick meets it |
| --- | --- |
| Public source | This repository is public. |
| Transparent page from the first paint | `html.xapp` and `body` are `background: transparent` in a style tag in `index.html`, before the stylesheet. The chart itself stays on `--bg`. |
| `xAppStyle` | `LIGHT`, `DARK`, `MOONLIGHT`, and `ROYAL` set the theme before paint. Royal uses the dark theme so text stays readable in every Xaman theme. |
| No Connect, Login, or Disconnect inside the xApp | `xAppToken` or `?xapp=1` hides Connect, Disconnect and the Xaman button. The SDK exchanges the one-time token and fills the watch wallet. Signing is a separate button the user presses. There is no QR. |
| Privacy, Terms, and Support inside the xApp | The top-right More menu (`#xapp-more-legal`) has Support (`https://x.com/swapwick` via `openBrowser`), Privacy, and Terms. They are not pinned above the tabs. |
| Independence | That same menu says Swapwick is not affiliated with XRPL Labs or Xaman. |
| Fees explained before sign | The preview says one signature, and notes that the network fee is shown in Xaman before you sign. Swapwick charges nothing. |
| No seed entry | The UI never asks for a family seed, secret numbers, or a private key. |
| Signing only after a click | `openSignRequest` runs from the sign button, not on load. |
| External links | Links to another host, `target=_blank`, GitHub, explorers, and the X share intent call `xapp.openBrowser` (or `postMessage` `{command:'openBrowser'}`). Same-origin Privacy and Terms stay in the webview. |
| Close | There is no close control in the xApp. Xaman's own back gesture leaves the app. The page does not push a history entry. |
| Account-scoped chart state | Drawings, templates, indicator settings, and Fib defaults are stored under that r-address. |
| No payload polling | After `SIGNED`, nothing is read or looked up; the payload is read once only if no event arrives before the 95 s timeout (for example after the back gesture). |
| 360px, 16px text, 40px targets | The More-menu links and the bottom tabs use at least 40px targets. The panels sit on the tab bar. |

## What Mateusz does in the Xaman console

These steps are not in the repo:

- Complete Xaman KYC and use a non-anonymous identity.
- Upload `public/icons/icon-512.png`.
- Set the xApp URL to `https://swapwick.com/?xapp=1` and the origin to `https://swapwick.com`.
- Use the same public API key as `VITE_XAMAN_API_KEY`.
- Add testers by Device ID (up to 10, plus the owner).
- File the review ticket in the Xaman Support xApp, not on the website. Include the GitHub link and the transaction types (OfferCreate, TrustSet, AMMDeposit, AMMWithdraw, OfferCancel).
- If Cloudflare's content security policy is tighter than the Worker header, allow `https://xumm.app`, `https://*.xumm.app`, `wss://xumm.app`, and `wss://*.xumm.app`.

## Review checklist

- Launch URL is `https://swapwick.com/?xapp=1` and the icon is the 512 PNG.
- A URL with only `xAppToken` (no `?xapp=1`) is still the xApp. Connect and the site footer are hidden. Close sends the xApp close command. |
- Swap signs in the Xaman sheet, not a QR code.
- A market swap is one signature. Declining that sheet sends nothing.
- An XRPScan link opens with Xaman's in-app browser.
- The API key in the console matches the key the site already uses. An empty key leaves signing disabled.

## CSP

No new script host. The SDK stays on this origin (`script-src 'self'`).

`connect-src` already needs the Xaman hosts the SDK uses to exchange the one-time token and to create payloads:

- `https://xumm.app`
- `https://*.xumm.app`
- `wss://xumm.app`
- `wss://*.xumm.app`

`openSignRequest` and `openBrowser` are messages to the Xaman webview, not page network calls. They do not need extra `frame-src`.

If the Cloudflare header rule is tighter than the list above, add those four Xaman entries.

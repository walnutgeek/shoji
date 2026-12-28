# The gateway proxies any box loopback port, routed by `p<port>.localhost`

Agents start dev servers on a box and print `http://localhost:3000`. From a remote box, your everyday browser can't reach that. Clicking such a link now opens it as a **box server** tab in a viewer. The page is reached through the box's gateway, over the ssh forward that already carries it. A request to `http://p<port>.localhost:<gateway port>/…` is proxied, websockets included, to the box's own loopback `<port>`. Chromium resolves every `*.localhost` to loopback, so this needs no DNS and no new ssh. Each server also gets an origin of its own, with the app at its root. That is what makes real dev servers work: root-relative assets, hot reload over websockets, cookies.

Any port except the gateway's own is proxied. No list is kept. The forward listens only on your machine's loopback, so whoever can reach the proxy can already reach the gateway's API. The trust boundary stays "processes on your machine", and the proxy doesn't widen it.

Decided in the grill of 2026-12-26 on #46.

## Considered Options

- **Path-prefixed proxy (`/port/3000/…`).** Rejected: most dev servers emit root-relative URLs (`/static/app.js`, `/@vite/client`), and those break under a prefix.
- **A new `ssh -L` for each port.** Rejected: it needs a second ssh or a ControlMaster, plus teardown, and it does nothing for the local box.
- **Proxy only ports that were clicked this session.** Rejected: any local process could add to the list through the same API. It also breaks reloads after a restart and gives no real protection.
- **Ports listed in `box.json`.** Rejected: every new dev server would need an edit first.
- **Make clicked servers live artifacts.** Rejected: the gateway didn't start them, so it shouldn't stop or snapshot them, and they would crowd history with things nobody showed. Live artifacts stay their own, later feature.
- **Rewrite absolute `localhost` URLs in response bodies.** Rejected as fragile. Only a redirect's `Location` header that points at the box's own `localhost:<port>` is adjusted (and a `Set-Cookie` with no `SameSite`, see Consequences).

## Consequences

- A box server tab is sandboxed with `allow-same-origin`, which artifact frames never get. Its origin differs from the shell page's, so it still can't reach the answer API, and the shell only accepts an answer from a frame showing that review.
- The proxy changes one more header: a `Set-Cookie` with no `SameSite` attribute gets `SameSite=None; Secure` added (`Secure` only if missing). The box server tab is a cross-site frame (`p<port>.localhost` inside a `127.0.0.1` page), and Chromium treats a cookie with no `SameSite` as Lax there and drops it, so most dev servers' login sessions would fail. Chromium counts `*.localhost` as a secure context, so `Secure` cookies are accepted over http. A cookie that names its own `SameSite` is left alone; one set Lax or Strict still doesn't work in the tab. Every other header and the body are untouched. *Added 2026-12-26 (#50).*
- The answer API itself refuses a browser POST whose `Origin` isn't the gateway's own, and any body that isn't `application/json` (#51), so a box server page can't answer by `fetch` either. A Host that isn't loopback is refused too, which stops DNS rebinding. *Added 2026-12-26 (#51).*
- A box server tab's frame keeps `allow-same-origin`, so it must never show a page of the gateway's own origin with that origin. Every artifact is served with a `Content-Security-Policy: sandbox` that has no `allow-same-origin` (the flags of an artifact tab's frame), so an artifact runs with an origin of its own wherever it loads. Making an artifact has the answer's guard. In the client, a box server tab's frame can't leave its own `p<port>.localhost` host: a link off it goes to the everyday browser. *Added 2026-12-27 (review of #53).*
- A local box goes through the same proxy, so a link behaves the same wherever the space's agent runs.
- A gateway older than this change doesn't know the host names. A box server tab against it shows the gateway's ordinary 404.

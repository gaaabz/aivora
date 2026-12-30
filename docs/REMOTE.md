# Remote access

How another device reaches an Aivora that runs on a computer. It is off until the person turns it on in
**Ajustes > Dispositivos** (Settings > Devices).

## The path of a request

```
phone ── HTTPS over the tailnet ──> Tailscale Serve ──> 127.0.0.1:<remote port> ──> backend
window ────────────────────────────────────────────────> 127.0.0.1:<window port> ──> backend
```

- The backend has two servers, both on `127.0.0.1`. The window port accepts only the launch token. The remote port
  accepts only session keys, and exists only while remote access is on. The port a request arrives on says which
  rules apply: the source address proves nothing, because Serve also calls from `127.0.0.1`.
- The remote address is `https://<computer>.<tailnet>.ts.net:8444`. If another program has that Serve port, Aivora
  takes the next free one up to 8449 and keeps it. Tailscale Funnel cannot publish these ports on the internet.
- The local port can change. Aivora points its Serve entry to the new one, so the address stays the same.
- Aivora writes down the entry it creates. It removes that entry when remote access is turned off and when the app
  closes, and only if it still points where Aivora left it. After a crash it does so at the next start.

## Pairing

1. The person chooses a name and a permission. Aivora shows a QR and a code of 8 characters.
2. The QR opens `/vincular#CODE`. The code is in the fragment, which browsers do not send to the server.
3. The page sends the code with `POST /remote/pair` and receives
   `{ key, installationId, pairingId, permission }`.
4. Every later request carries `Authorization: Bearer <key>`.

A code works once and lasts 5 minutes. A new code replaces the previous one. All the attempts together are limited
to 10 per minute. The key has 256 bits, and Aivora stores only its SHA-256. A session ends after 30 days without use.

The page keeps the key in `localStorage`, not in a cookie: a cookie would also reach the other programs that the same
computer publishes on other ports.

## Permissions

`apps/backend/src/remote/route-access.ts` lists every route of the backend and who may call each method:

| Value | Who |
| --- | --- |
| `closed` | nobody from outside |
| `device` | "Mi dispositivo" (My device) |
| `any` | any paired device |
| `ticket` | who has a ticket that a "Mi dispositivo" asked for: only `GET /media` |
| `public` | no key needed: the pairing page, the exchange of the code and the files of the interface |

A route that is not in the list does not exist, not even for the window. **To add a route**, write it there and in the
lists of `apps/backend/test/remote-access.test.ts`.

A person can only call `GET /remote/session`, which answers the names of their clients. A route opened to a person
must check the client of each request against `clients` of the pairing.

"Mi dispositivo" can send prompts, so it can make the agents work on the computer. It is as powerful as sitting in
front of the chat.

## The interface

`GET /`, `GET /assets/…` and the files that install the app (`/manifest.webmanifest`, `/sw.js` and the icons) serve the
same web build that the window shows. They need no key because they hold no data and no secret: a page without a key goes to `/vincular`, and `/vincular` sends "Mi dispositivo" back to `/`. A
person stays on the pairing page.

- Only the paths listed in `apps/backend/src/remote/interface-files.ts` and the names found in the `assets` folder are
  served. The requested path is never turned into a path of the disk.
- The files of `assets` have a hash in their name and are kept for a year. The others are checked again on every visit.
- The content security policy is the one of the window without its connections to `127.0.0.1`, plus
  `frame-ancestors 'none'`. A test compares it with `apps/web/index.html`.
- From the source code, run `pnpm build` once: the backend serves `apps/web/dist`.

There is one interface and two bridges. `createBridge` (`apps/desktop/src/bridge.ts`) gives both the same shape: in the
window it speaks to Electron, and in the browser `apps/web/src/remote/network-bridge.ts` answers the same channels
with requests to the backend.

## The app on the phone

The address can be installed: **Add to Home Screen** in Safari on iPhone, **Install app** in Chrome on Android and on a
computer. On iPhone the installed app does not share its storage with Safari, so it asks for a code of its own the
first time. The code is typed in the app itself, at `/vincular`.

### One interface, two widths

The layout answers to the width and to the finger, not to a second set of screens. `startRemote` puts `data-remote` on
`<html>`, and every phone rule needs it, so the window of the computer never changes, not even with zoom.

- `phone:` (`usePhone`): narrower than 768 px. The sections and the chats move to a sheet at the left, and the piece
  panel covers the chat.
- `touch:` (`useTouch`): a finger. Targets of 44 px, fields of 16 px so that Safari does not zoom, and what appears on
  hover is always shown. Enter writes a new line and the button sends.
- `Contenido`, `Gráficas` and `Tareas` keep their layout of the computer inside an area that scrolls sideways.

Safari does not make the page smaller when the keyboard opens. `followKeyboard` copies the visible height and position
to `--app-height` and `--app-top`, and the whole interface is drawn in that space.

### The service worker

`apps/web/public/sw.js` exists for one case: opening the installed app with the PC off, when there is no page to show
the notice. It answers only the opening of `/` and `/vincular`. It asks the network and, if the PC does not answer, gives
a page of its own that says so and tries again. It does not store anything: no cache, no chats, no media, no key. Every
other request goes to the network without passing through it.

### After an update of Aivora

Nothing old can stay, because nothing is stored. A page that was already open asks for `/` when it is shown again or
recovers the connection, and compares the script of that page with its own. If they differ it reloads, or shows a notice
with a button if the person has typed something.

## Images and videos

`<img>` and `<video>` cannot send `Authorization`, so the page asks for a ticket:

1. `POST /media/ticket` with the key and `{ clientId, id, mime }` answers `{ url: "/media?ticket=…" }`.
2. `GET /media?ticket=…` sends the file. It accepts `Range`, so a video can start in the middle, and it reads the file
   as a stream, so a large video is never whole in memory.

A ticket has 256 random bits, opens one file and lives in memory. It ends 6 hours after its last use, when its device is
revoked or loses the permission, and when Aivora closes. After that, the piece must be opened again. A copied address
can open that one file until then, but only from the tailnet.

The other options were worse. The key in the URL would leave it in histories. A cookie would reach the other programs
that the same computer publishes on other ports. A service worker would have to hold the key and to answer the ranges
of Safari itself. The ticket needs no worker, and the worker of the installed app never sees `/media`.

The backend takes the client, the identifier and the type of a file, never a path. It checks their format, builds the
path, resolves it and refuses the file if a link changed it.

## Files and commands in the message box

The menu of `@` and `/` asks two routes, open to "Mi dispositivo":

- `GET /mentions/files?client=&search=` answers at most 50 files of that client: those of the library, by identifier,
  and those of the client folder, by their path inside it. The absolute path never travels.
- `GET /mentions/commands?instance=` answers the name and the description of the commands that the provider reports.

A message carries its references next to its text. The backend checks each one when the message is sent, and again
when its turn starts: the client must be the one of the chat, and `..`, absolute paths, links, hidden files and keys are
refused. Only the agent, on the computer, receives the path of the file.

## Connection and repeated messages

- The chat arrives at `GET /session/events`. After a cut, the page connects again with the last event it saw in
  `Last-Event-ID` and receives only the later ones. If the backend no longer has them, it sends the whole chat.
- The backend writes an empty comment every 15 seconds on remote streams. The page connects again after 40 seconds of
  silence, when the network returns, and when it is shown after a while.
- Every request that changes a chat carries an `Idempotency-Key`. The page repeats it with the same key when the answer
  does not arrive, and the backend gives the first answer again. It remembers the last 200, in memory: if Aivora
  restarts between two attempts, the message could run twice.
- Some answers take long: a message sent to steer a run waits until the agent has started. After 10 seconds the backend
  answers `202`, and the page asks again with the same key for as long as the computer says so. Only four attempts
  without any answer end in "No se pudo contactar con la PC".
- When a request fails or a stream is cut, the page asks `GET /remote/session`. Two failures in a row show "Tu PC no
  responde" with a button to retry. The page keeps asking every 5 seconds, and the notice goes away alone. A `401` is not
  that case: the device was revoked, and the page goes to `/vincular`, which says it.
- Several devices can follow the same chat. The first answer to a question wins and the others are refused. Two stops
  of the same run are one.

Only the chat is live. Pieces and tasks are read again when the open chat changes them, and clients when the page opens.

## What stays on the computer

The built-in browser, the vault, the settings of providers, video, memory and devices, and the updates of the app. The
backend refuses them, and the interface hides them or says that they are done on the computer.

## Identifiers

- `installationId`: one per Aivora, created once and kept in the database (`installation.json`).
- `pairingId`: one per pairing, and the one that is revoked.

Neither gives access. Only the session key does.

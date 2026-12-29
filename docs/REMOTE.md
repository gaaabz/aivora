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
| `public` | no key needed: the pairing page and the exchange of the code |

A route that is not in the list does not exist, not even for the window. **To add a route**, write it there and in the
lists of `apps/backend/test/remote-access.test.ts`.

A person can only call `GET /remote/session`, which answers the names of their clients. A route opened to a person
must check the client of each request against `clients` of the pairing.

"Mi dispositivo" can send prompts, so it can make the agents work on the computer. It is as powerful as sitting in
front of the chat.

## Identifiers

- `installationId`: one per Aivora, created once and kept in the database (`installation.json`).
- `pairingId`: one per pairing, and the one that is revoked.

Neither gives access. Only the session key does.

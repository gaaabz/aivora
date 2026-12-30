# Releasing a version

The installed app looks for its updates in the releases of this repository, 15 seconds after it opens and every
hour. Publishing a release is what reaches the people who already have it.

## Steps

1. Merge `dev` into `main`. That pull request runs all the tests on Windows, but builds no installer and
   checks nothing on macOS. To check them before publishing, run by hand on `main` the **Windows installer** and
   **macOS installer** workflows, and **Checks** with a Mac machine. They attach nothing.
2. On GitHub, draft a release from `main` with a new tag `vX.Y.Z`, higher than the last one. The tag is the
   version the app shows.
3. Write the notes as a plain list, one change per line, with the most important first. The app shows the first
   eight as text next to the button: no pictures, no links, no formatting.
4. Publish it. A draft reaches nobody.
5. Wait for the **Windows installer** workflow to finish. It attaches three files to the release:
   - `Aivora-Setup-X.Y.Z-x64.exe`, the installer,
   - `Aivora-Setup-X.Y.Z-x64.exe.blockmap`, which lets the app download only what changed,
   - `latest.yml`, which announces the version. It goes last: until it is there, the app says it is up to date.

If the workflow fails nothing is attached and nobody is offered the version. Fix it and publish the next number.

The **macOS installer** workflow runs on its own at the same time. It attaches `Aivora-X.Y.Z-mac-arm64.dmg` (Apple
Silicon) and `Aivora-X.Y.Z-mac-x64.dmg` (Intel), and last `latest-mac.yml`, which announces the version to the Macs.
Windows never waits for it: if it fails, the Windows release is complete and the Macs say they are up to date. Run
its failed jobs again to add the files to the same release. Both installers must pass before any of them is attached.

On macOS the app only shows the notice and opens the page of the release. It reads the version number from
`latest-mac.yml` and downloads nothing.

## If a version is bad

Publish a higher version with the fix. The app never goes back to a lower one. Marking the bad release as a
pre-release stops new computers from getting it, and does not change the ones that already installed it.

## What protects an update

- The address is this repository, written inside the package when it is built. The app takes no other address from
  a variable, an argument or a data file, and the workflow checks it on the package it attaches.
- `latest.yml` and the installer come over HTTPS, and the installer must match the SHA-512 of `latest.yml`.
  A file that does not match is thrown away and the installed version keeps working.
- The installers of a release are built without the dependency cache: everything is downloaded again and checked against
  the lockfile and the checksums of Electron.
- Updating replaces the program only. The data in `%APPDATA%\Aivora`, or `~/Library/Application Support/Aivora` on
  macOS, is not touched.

## The encryption of the cookies

The Windows package turns on the `EnableCookieEncryption` fuse of Electron, and the **Windows installer** workflow
fails if the packaged executable has it off. The cookies of the embedded browser, which keep the sessions of the
clients, are then encrypted on disk with a key that Windows protects for the user.

- **It cannot be turned off again without losing the sessions.** A version without the fuse cannot read the encrypted
  cookies, and every client would have to sign in again.
- A version that updates keeps its sessions. Electron reads the old cookies and encrypts each one the next time it is
  written. A cookie that its site does not send again stays in plain text until it expires or is deleted, which can take
  months. Signing out in the site and in again writes the cookies of the session again.
- Electron 40 needs a version with electron/electron#49350 and electron/electron#49375: 40.0.0 or later, not its
  previews. Without them the encryption gets no key.
- It does not protect against a program that runs as the same user, which can ask Windows for the same key.
- On macOS the fuse stays off and Aivora does not encrypt the cookies. The signature changes in every version, so the
  keychain would ask again after each update.

## What does not protect it

The macOS app has an ad-hoc signature, without an Apple certificate. It lets the app open on Apple Silicon and shows
that its files are complete, but macOS cannot check who published it. Each version has a different signature, so the
keychain asks again for permission after an update.

The Windows installer has no code signature. The SHA-512 proves that the file arrived whole, not who published it, because
it comes from the same place as the file. **Whoever controls this repository can send code to every computer that
has Aivora.** So:

- keep two-factor authentication on every account that can write here, and few of those accounts,
- treat a change to the workflow or to `scripts/package.mjs` as a change to every installed computer,
- never attach or replace the files of a release by hand.

# Releasing a version

The installed app looks for its updates in the releases of this repository, 15 seconds after it opens and every
hour. Publishing a release is what reaches the people who already have it.

## Steps

1. Merge `dev` into `main`. Pull requests check the macOS installer only on Intel, so to check Apple Silicon before
   publishing, run the **macOS installer** workflow by hand on `main`. It attaches nothing.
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

When GitHub has no machine for a job, the **Rerun the jobs without a machine** workflow runs that job again, up to
three times. It never repeats a job that really failed.

On macOS the app only shows the notice and opens the page of the release. It reads the version number from
`latest-mac.yml` and downloads nothing.

## The speech engine for macOS

whisper.cpp publishes no `whisper-cli` for macOS, so this repository compiles it. The **macOS speech engine** workflow
builds version 1.9.2 from its pinned commit for Apple Silicon and Intel, checks that it only needs libraries of
macOS 13, signs it ad hoc and transcribes a Spanish voice with it. It only keeps the two files as artifacts of the run.

They are published by hand in a release of their own, `whisper-cli-1.9.2-mac`, that is not a version of the app:

- it is always a **pre-release**, so GitHub never gives it as the latest release, which is the only one the installed
  apps ask for,
- its tag does not start with `v`, so the installer workflows skip it.

`apps/backend/src/videos/speech-suite.json` pins the size and SHA-256 of each file. Never replace a file of that
release: publish another tag and change the pins, or nobody can install the engine.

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

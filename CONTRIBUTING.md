# How to contribute

Anyone can open an issue, fork the repository and propose a change.

## Propose a change

1. If the change is large, open an issue first to agree on it.
2. Fork the repository and create your branch from `dev`.
3. Install and start the project as [`README.md`](README.md#development) explains.
4. Run `pnpm lint` and `pnpm typecheck`, and push when both pass.
5. Open the PR into `dev`, not into `main`. Explain what changes and why.

Write docs, code, commits, branches, issues, pull requests and releases in English.

Do not include keys, client data or paths of your computer in the code, the messages or the screenshots.

Contributions are accepted under the same license as the project, [Apache-2.0](LICENSE).

## Checks

Each PR into `dev` runs one job on Linux, **All checks**: the format, the types and all the tests. A PR into `main` runs all
the tests on Windows instead. Nothing runs for a draft, or when only documents, their images or the license change. If your
PR comes from a fork, the checks start when the maintainer authorizes them.

The maintainer can start by hand the workflow **Checks**, to run the tests on Windows or macOS, and the workflows
**Windows installer**, **macOS installer**, **macOS designed images** and **macOS videos**.

To run on Linux the tests that open Electron, you need a display and permission for its sandbox:

```sh
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
xvfb-run --auto-servernum pnpm test
```

The first command is for Ubuntu 24.04 and lowers a protection of the system until you restart it.

## Branches and versions

- `dev` receives all the changes. Only the maintainer merges the PRs.
- `main` only receives versions, from `dev`.

To publish a version, the maintainer merges `dev` into `main` and publishes a GitHub release from `main` with a new tag
`vX.Y.Z`. `windows-installer.yml` builds the installer, tests it on a clean Windows and attaches it to that release. The
same workflow can be started by hand to test the installer without publishing anything: the file stays in the run for 3
days.

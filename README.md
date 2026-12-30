<p align="center">
  <a href="https://gaaabz.dev/aivora/?lang=en"><picture>
    <source media="(max-width: 600px)" srcset=".github/assets/cover-phone.webp">
    <img src=".github/assets/cover.webp" width="100%" alt="Aivora, AI content studio for every brand you run. Its window shows three posts of a bakery, already approved.">
  </picture></a>
</p>

<h1 align="center">Aivora</h1>

<p align="center">
  <strong>Prepare the social media content of all your clients from one chat.</strong><br>
  A free and open source application for Windows and Mac.
</p>

<p align="center">
  <a href="https://github.com/gaaabz/aivora/releases/latest"><img src=".github/assets/download-windows.webp" width="250" alt="Download for Windows"></a>
  <a href="https://github.com/gaaabz/aivora/releases/latest"><img src=".github/assets/download-mac.webp" width="250" alt="Download for Mac"></a>
</p>

<p align="center">
  <a href="https://github.com/gaaabz/aivora/releases/latest"><img src="https://img.shields.io/github/v/release/gaaabz/aivora?label=version&color=ff5a00&labelColor=0a0a0b" alt="Latest version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-ffb020?labelColor=0a0a0b" alt="Apache 2.0 license"></a>
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="#what-you-need">What you need</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#your-data">Your data</a> ·
  <a href="#development">Development</a> ·
  <a href="#license">License</a>
</p>

Aivora is for people who run the social media of several brands. You ask an AI agent, Claude Code or Codex, for the
content, and the agent works with the data of each client: their brand, their pieces, their tasks and their calendar.
You review the result and decide what gets published.

It has no accounts and no server of its own: it uses the official Claude Code and Codex programs, with the session you
already have on your computer.

**The interface of Aivora is in Spanish for now.** This page gives the Spanish name of each button, with its meaning.

## How it works

1. **Ask.** You choose the client and describe the job in your own words.
2. **Review.** Each piece comes with its text, its image or video, and its date. You correct it by hand or ask for
   another change in the chat.
3. **Schedule.** You see all your clients in one calendar, by day, week, month, list or board.
4. **Publish.** Aivora takes the pieces to Instagram and Facebook through Meta Business Suite, in a browser that you can
   watch inside the application. It only publishes the pieces you approved.

<p align="center">
  <img src=".github/assets/calendar.webp" width="100%" alt="January in the Aivora calendar, with the posts of three clients, each one in its own colour.">
</p>

<p align="center">
  <img src=".github/assets/publish.webp" width="100%" alt="Aivora schedules three approved pieces in Meta. On the right, the browser of the application shows one of them.">
</p>

<p align="center"><sub>The images are a recreation of the application, translated into English. The clients are invented.</sub></p>

## What it does

<p align="center">
  <img src=".github/assets/brand.webp" width="400" alt="Learns each client’s brand. It looks at their posts and suggests colours, typefaces and tone. You confirm what is right.">
  <img src=".github/assets/designs.webp" width="400" alt="Designs posts, carousels and stories. It uses the client’s logo and colours, and keeps every version in case you prefer an earlier one.">
  <img src=".github/assets/video.webp" width="400" alt="Edits video from the chat. Cuts silences and filler words, adds subtitles and changes the format. The original stays untouched.">
  <img src=".github/assets/memory.webp" width="400" alt="Remembers what you decided. Saves preferences and corrections per client for the next conversation.">
  <img src=".github/assets/routines.webp" width="400" alt="Repeats requests as routines. Pick the days and the time. The agent starts by itself while Aivora is open.">
  <img src=".github/assets/tasks.webp" width="400" alt="Sorts tasks by client. Ask it to note something down and it shows up in the list, with its date and priority.">
</p>

Conversations are also kept separate for each client. Some features depend on your system: see
[the table](#what-works-on-each-system).

## What you need

- **A computer** with 64-bit Windows (x64), or a Mac with macOS 12 or later, with Apple Silicon or Intel.
- **Claude Code or Codex**, signed in. If you have neither, you can install them from **Ajustes › Proveedores**
  (Settings › Providers).
- **To create images with AI:** Codex with a paid ChatGPT plan.
- **To publish:** Claude Code.

### What works on each system

| Feature                                                 | Windows              | macOS                       |
| ------------------------------------------------------- | -------------------- | --------------------------- |
| Chat, content, calendar, tasks, routines and publishing | Yes                  | Yes                         |
| Designed images                                         | Yes                  | From macOS 13               |
| Creating, converting and editing videos                 | Yes                  | From macOS 13               |
| Subtitles, dictation and removing filler words          | Yes                  | Not yet                     |
| Updates                                                 | From the application | A notice, then you download |

Designed images, videos, dictation and memory use additional programs. Aivora shows what it is going to download, and
installs it only if you accept. **Ajustes** (Settings) shows what it can install on your computer.

## Installation

Download Aivora only from the [latest release](https://github.com/gaaabz/aivora/releases/latest) of this repository. The
installers are not signed yet, so your system will warn you the first time.

### Windows

1. In the [latest release](https://github.com/gaaabz/aivora/releases/latest), download the file that ends in
   `-x64.exe`.
2. Open it. Windows may warn you that the publisher is unknown: choose **More info** and then **Run anyway**.

It is installed only for your user and does not ask for administrator permission.

<details>
<summary><strong>How it updates on Windows</strong></summary>

<br>

Aivora looks for new versions when it opens and every hour. When there is one, it shows a button at the bottom of the
sidebar to download it, and it installs nothing until you confirm. You can also look for it in **Ajustes › General**
(Settings › General).

</details>

### macOS

**Aivora does not have Apple's signature, so macOS cannot check who published the app.** That is why it blocks the app the
first time.

<details>
<summary><strong>Steps to install it and open it the first time</strong></summary>

<br>

1. Open the Apple menu › **About This Mac** and look at the chip. In the
   [latest release](https://github.com/gaaabz/aivora/releases/latest), download the file that ends in `-mac-arm64.dmg` if
   it is Apple (M1 or later), or in `-mac-x64.dmg` if it is Intel.
2. Open the file and drag **Aivora** to the **Applications** folder.
3. Open Aivora from **Applications**. macOS blocks it the first time: close the warning without moving the app to the
   Trash.
4. Go to **System Settings › Privacy & Security**, scroll down to the notice about Aivora and click **Open Anyway**.
   macOS asks for the password of your Mac.

The permission in step 4 is only for Aivora. You do not need to turn off any protection of the system, and you should not
do it even if someone asks you to.

When you close the window, Aivora stays open in the Dock. To quit, use **Aivora › Salir de Aivora** (Quit Aivora) or
Cmd+Q.

</details>

<details>
<summary><strong>How it updates on macOS</strong></summary>

<br>

Aivora tells you when there is a new version and opens its download page, but it does not install it. To update, quit
Aivora and repeat the steps: when you drag it, choose **Replace**. Your data is kept.

After an update, macOS may ask for your password so that Aivora can use its key in the keychain, “Aivora Safe Storage”:
choose **Always Allow**.

</details>

## Your data

**Aivora keeps its data on your computer**, in a folder that you can open and delete.

**What leaves it:** what you write in the chat and the files the agent uses reach Anthropic or OpenAI through Claude Code
or Codex, depending on which one you choose. What you publish reaches Meta.

<details>
<summary><strong>What it stores and where</strong></summary>

<br>

The folder is `%APPDATA%\Aivora` on Windows and `~/Library/Application Support/Aivora` on macOS:

| Path                                   | Content                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `aivora.db`                            | Clients, conversations, pieces, tasks, routines and publications                                        |
| `media`, `brand`                       | Images, videos and brand files of each client                                                           |
| `vault.json`, `providers-secrets.json` | Keys, encrypted with the protection of Windows or the macOS keychain                                    |
| `Partitions`                           | Sessions of the browser of the application, separate for each client. Cookies encrypted on Windows only |
| `memory`                               | Memory of the agents, if you install it                                                                 |
| `suites`                               | Additional programs that you accepted to install                                                        |

On Windows, the cookies in `Partitions`, which keep those sessions, are encrypted with the protection of Windows. After
updating from a version that did not encrypt them, each one is encrypted the next time its site writes it, and until then
it stays in plain text. On macOS, Aivora does not encrypt the cookies. The rest of `Partitions` is not encrypted on either
system. This protection does not cover a program that runs as your same user: it can read the cookies and the keys.

When you uninstall Aivora, that folder is kept. Delete it by hand if you want to remove the data.

</details>

## Development

You need Node.js 22 or later and pnpm. The automatic checks use Node.js 22 and pnpm 11.20.0.

```sh
git clone https://github.com/gaaabz/aivora
cd aivora
pnpm install
pnpm dev
```

`pnpm dev` opens the application and uses port 5173. To use another one, set `AIVORA_DEV_PORT`. Its data goes to the
`Electron` folder, next to the one of Aivora and separate from the data of the installed application.

| Command          | What it does                        |
| ---------------- | ----------------------------------- |
| `pnpm lint`      | Checks the format and common errors |
| `pnpm typecheck` | Checks the types                    |
| `pnpm test`      | Runs all the tests                  |

| Folder               | What it contains      |
| -------------------- | --------------------- |
| `apps/web`           | Interface             |
| `apps/desktop`       | Window and browser    |
| `apps/backend`       | Agents and data       |
| `packages/contracts` | Types that they share |

## Contributing

You can open an [issue](https://github.com/gaaabz/aivora/issues), fork the repository and propose a change to `dev`. The
steps are in [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

Aivora uses the [Apache 2.0](LICENSE) license. You can use it, change it, share it and build your own product on a copy,
also to sell it.

If you distribute a copy, or a product built on Aivora:

- include the license and keep the copyright notices,
- keep the credits of [`NOTICE`](NOTICE), which name the original project,
- say which files you changed.

The license does not let you use the name or the logo of Aivora as the brand of your product. This summary does not
replace the text of the license.

### Third-party notices

Third-party code keeps its own license. The notices are in [`LICENSE-t3code.md`](LICENSE-t3code.md),
[`LICENSE-hyperframes.md`](LICENSE-hyperframes.md) and the `LICENSE` file of each folder in [`third_party`](third_party).

For videos, Aivora downloads FFmpeg 9.1 (GPLv3 license). On macOS it is compiled by
[Martin Riedl](https://ffmpeg.martin-riedl.de), with its
[source code](https://git.martin-riedl.de/ffmpeg/build-script), and on Windows by
[Gyan Doshi](https://www.gyan.dev/ffmpeg/builds/).

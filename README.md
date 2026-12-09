# Foolscap

A minimalist writing app for macOS and Linux: one centered column, a title, and a toolbar that only appears when text is selected.

## Full disclosure
Foolscap is a personal project. I built it mostly with Claude, and its design is inspired by Medium's writing editor. It isn't affiliated with or endorsed by Medium or Anthropic.

It's shared as is, with no warranty: download, install, clone or fork it at your own risk. See LICENSE for the full terms.

## Writing tools

- **Copy for Google Docs** (Export menu, or ⌥⌘C): puts the draft on the clipboard as clean headings, lists and links with no fonts or colours. A plain ⌘C of a selection is cleaned the same way.
- **Countdown timer** (hourglass, or ⌥⌘T): 1 to 180 minutes, pause and resume, add or remove a minute while it runs, chime and word tally at the end.
- **Hemingway mode** (Write menu, or ⇧⌘⌫): Backspace, Delete, cut and undo are switched off. Typing over a selection adds after it.
- **Suggest Next Line** (⌘J, or the sparkle beside an empty line): asks Claude for the first sentence of the next paragraph. Tab keeps it, Esc dismisses, ⌘J tries another.

### Setting up suggestions

Suggestions use the Claude API, which needs its own key and is billed separately from a Claude subscription.

1. Create a key at https://platform.claude.com/settings/keys. Scope it to a workspace, and give that workspace a spend limit.
2. In Foolscap open **Aa**, paste the key under "Next-line suggestions", and press Save.

The key is stored encrypted with the system's key store: the Keychain on a Mac, GNOME Keyring or KWallet on Linux (`anthropic-key.bin` holds the encrypted copy). With no key store running, the key is kept only until you quit. The editor page can set or remove the key but cannot read it back. Text leaves the Mac only when a suggestion is requested: the title, up to about 12,000 characters before the caret and 1,500 after.

Request code is in `src/assistant.js`. Models: `claude-haiku-5-5` (default) or `claude-sonnet-5-5`.

## Where the writing lives

`~/Library/Application Support/Foolscap/Writing/` on a Mac, `~/.config/Foolscap/Writing/` on Linux.

- `Drafts/` — one `.html` file per draft. Each opens in any browser, with or without the app.
- `Backups/<draft id>/` — timestamped versions. Every version from the last 24 hours is kept; before that, the last one of each day.
- `Deleted/` — drafts removed in the last 30 days.
- `settings.json`

File ▸ Show Backups in Finder (Files on Linux) opens the folder. File ▸ Choose Backup Folder… points backups somewhere else (iCloud Drive, Dropbox, an external drive).

## Run from source

    npm install
    npm start

## Tests

    npm test                                   # storage: saving, versions, pruning, restore
    xvfb-run -a node test/e2e.js               # drives the real app (Linux); on a Mac drop xvfb-run
    xvfb-run -a node test/e2e2.js
    xvfb-run -a node test/e2e3.js             # copy, timer, Hemingway mode, suggestions (against a local stand-in API)

## Build the Mac app

    npx electron-packager . Foolscap --platform=darwin --arch=arm64 \
      --icon=build/icon.icns --app-bundle-id=app.foolscap.writer --asar --no-prune \
      --out=dist --overwrite --ignore='^/(?!(src|package\.json|LICENSE|README\.md)($|/))'

Use `--arch=x64` for Intel Macs. Built on a Mac, finish with
`codesign --force --deep -s - dist/Foolscap-darwin-arm64/Foolscap.app`.

The current Electron needs macOS 13 or later. For macOS 12 (Monterey), add
`--electron-version=43.9.1`: Electron 43 is the last release that runs there, and it
gets security fixes only until January 2027. The code runs unchanged on both versions.

To rename the app, change `productName` in `package.json`, `app.setName(...)` in `src/main.js`,
and the name in the command above.

## Linux

Shortcuts use Ctrl where the Mac uses ⌘, and Alt for ⌥. Three differ because Linux desktops
already use the Mac versions: the timer is **Ctrl+T**, margins are **Ctrl+[** and **Ctrl+]**,
and full screen is **F11**. Settings are under Edit ▸ Settings… (Ctrl+,).

Build the packages on a Linux machine, after `npm install`:

    bash build/linux.sh            # x64 and arm64
    bash build/linux.sh x64        # one architecture

It writes to `dist/linux/`:

- `foolscap_<version>_amd64.deb`, `_arm64.deb`: Debian, Ubuntu, Mint, Pop!_OS. Install with
  `sudo apt install ./foolscap_<version>_amd64.deb`.
- `foolscap-<version>-1.x86_64.rpm`, `.aarch64.rpm`: Fedora, RHEL, openSUSE.
- `Foolscap-<version>-x86_64.AppImage`, `-aarch64.AppImage`: any distribution, no install.
  Only built when `appimagetool` is on the PATH (or `APPIMAGETOOL=/path/to/it`).
- `foolscap-<version>-linux-x64.tar.gz`, `-arm64.tar.gz`: unpack anywhere and run `./foolscap`.

The `.deb` and `.rpm` install to `/opt/Foolscap`, add `foolscap` to the PATH and the app menu,
and set up Chromium's sandbox (on Ubuntu 24.04 and later that includes an AppArmor profile).
The AppImage and the tarball can't do that; on systems that restrict user namespaces the
AppImage starts without the sandbox, and the tarball needs `./foolscap --no-sandbox`.
The `.deb` maintainer comes from `git config`, or set `MAINTAINER="Name <email>"`.

Electron apps need glibc, so these don't run on musl systems such as Alpine.

## Website

`site/` is foolscapapp.com: one static page in `site/public/`, served by Cloudflare Workers.
`site/wrangler.jsonc` tells Cloudflare to publish that folder; there is no build step.
In Cloudflare, the Worker is connected to this repo with its root directory set to `site`,
so every push to `main` republishes the page.

The download section points at the latest GitHub release and names the files to pick, so
release files should keep these names: `Foolscap-AppleSilicon.zip`, `Foolscap-Intel.zip`,
`Foolscap-Intel-macOS12.zip`, plus the Linux files from `build/linux.sh`.

## Layout

- `src/main.js` — window, menus, file dialogs
- `src/storage.js` — drafts, versions, settings (plain Node, no Electron)
- `src/assistant.js` — the Claude API request for next-line suggestions (plain Node)
- `src/preload.js` — the bridge between the two
- `src/renderer/` — the editor itself (`index.html`, `style.css`, `editor.js`)
- `build/icon.py` — draws the icon in each color; `build/linux.sh` and `build/linux/` — the Linux packages
- `site/` — the foolscapapp.com page

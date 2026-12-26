# Install Shuttle

This guide tells you how to install Shuttle in your browser from the zip file. The procedure takes
about five minutes.

You must have Chrome 120 or later. Only Chrome is tested. Edge and Brave are Chromium browsers and
may work, with almost the same steps.

> **Note:** The browser identifies an unpacked extension by the path of its folder. Do not move the
> `Shuttle` folder after you install it. Do not change its name. If the path changes, Shuttle
> starts again with default settings, and its videos on this computer stay with the old copy.

The download link is the same for each version:
`https://github.com/swarnavspujari/shuttle/releases/latest/download/shuttle.zip`. It always gives
the newest release. The [release page](https://github.com/swarnavspujari/shuttle/releases/latest)
has the release notes and the same file as `shuttle-<version>.zip` (for this release,
`shuttle-0.4.0.zip`).

## Windows

Follow "Install Shuttle on Windows" in the [README](../../README.md#install-shuttle-on-windows).

## Mac and Linux

1. Download [shuttle.zip](https://github.com/swarnavspujari/shuttle/releases/latest/download/shuttle.zip).
2. Extract it into a folder that you will keep, for example `~/Shuttle`. The folder must hold
   `manifest.json` and the `src` folder directly. If it shows only one folder, move the files up.
3. Open `chrome://extensions`.
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** and pick the `Shuttle` folder. A tab with the title "Welcome to Shuttle"
   opens.
6. Click the puzzle-piece icon and pin Shuttle.

## Check the download (optional)

`shuttle.zip` is a byte-for-byte copy of `shuttle-<version>.zip` on the release page, so it has the
same SHA-256 hash. The release notes show the hash, and `shuttle-<version>.zip.sha256` holds it.

- Mac and Linux: `shasum -a 256 shuttle.zip`
- Windows (PowerShell): `Get-FileHash .\shuttle.zip -Algorithm SHA256`

Versions 0.1.0, 0.2.0, 0.3.0, 0.3.1 and 0.4.0 were built on the maintainer's computer from the tagged commit, so they have no GitHub
build proof (`gh attestation verify` does not work for them). To check one another way, rebuild it:
clone the repository, run `git checkout v0.4.0` (or an earlier tag) and `node scripts/package.mjs` with the Node.js
version in `.nvmrc`, and compare the hash it prints.

## Set up your server

Shuttle records, trims, saves files and makes Patterns without a server. To send links and get
transcripts, it needs your own server, in your free Cloudflare account. Follow
[Set up your server](../../README.md#set-up-your-server) in the README: turn on storage (R2) in the
Cloudflare dashboard, then in a terminal:

```sh
git clone https://github.com/swarnavspujari/shuttle
cd shuttle/server
npm install
npx wrangler login
npm run setup
```

You need [Node.js](https://nodejs.org) 22.12 or newer. Run `npm install` before `npm run setup`: it
gets the version of Cloudflare's tool that Shuttle was tested with. Setup prints your server address
and owner key. Paste both into Shuttle, in **Set up your server**, and click **Connect**. If setup
stops, it says what your Cloudflare account still needs and where to click. See
[the server guide](../../server/README.md#if-setup-stops). To update the server later, see
[Update your server](update.md#update-your-server).

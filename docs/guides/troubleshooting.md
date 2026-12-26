# Troubleshooting

Find what you see in the list, read the cause, and follow the fix. If nothing here helps,
[open an issue](https://github.com/swarnavspujari/shuttle/issues/new/choose) and say what you did
and what you saw. Do not attach a screenshot that shows private data.

## Shuttle does not start

- **The card shows an error on `chrome://extensions`.** Click **Errors** on the card and read the
  message. A message about a missing file means the zip was extracted one level too deep: the
  folder must hold `manifest.json` and the `src` folder directly.
- **The Shuttle button is not in the toolbar.** Click the puzzle-piece icon and pin Shuttle.
- **Chrome says the manifest is not valid.** You need Chrome 120 or later. Open
  `chrome://settings/help` to update.

## Settings or videos disappeared

Chrome identifies an unpacked extension by the path of its folder. If you moved or renamed the
folder, Chrome made a new extension with default settings and an empty library. Load the old
folder path again, and keep it in one place.

## After an update the old version still runs

Click **Reload** on the Shuttle card on `chrome://extensions`. Check the version under **Details**.

## Recording

- **"This tab" cannot be chosen.** Chrome does not let extensions record its own pages
  (`chrome://`) or the Chrome Web Store. Choose **Screen or window** instead.
- **"The microphone is blocked for Shuttle."** Click **How to fix** in the popup and follow the
  steps, or record without sound.
- **The camera bubble and the controls are missing on another site.** You said no to keeping them
  on every page. Open the Shuttle popup on that page and they come back. To keep them everywhere,
  turn on **Keep camera and controls on every page** in Options.
- **Shuttle's control bar is in my tab video.** Chrome cannot leave a page element out of a tab
  recording. The bar shrinks to a dot after 3 seconds. Use **Screen or window** if you need a
  video without it.
- **The recording stopped by itself.** A recording stops after 2 hours, when the recorded tab or
  shared window closes, and when your disk has less than about 300 MB free.
- **The shortcuts do nothing.** Another extension may use Alt+Shift+R or Alt+Shift+P. Choose
  other keys on `chrome://extensions/shortcuts`.

## Steps

- **A step says "No picture".** Shuttle takes a picture only of the recorded tab while it is in
  front of a focused window. If you switched to another tab or window at that moment, or the page
  was too big to blur in time, the step has no picture. The instruction is still there.
- **Part of a step picture is blurred that I did not hide.** A frame from another site, such as a
  payment form or an embedded video, is blurred whole.
- **A value I typed shows "[hidden]" or ASK THE USER.** Shuttle hides passwords, card numbers,
  codes, keys and tokens, and email addresses unless you turn off **Hide email addresses I type** in
  Options.
- **Steps are missing in screen mode.** Steps are captured in Chrome tabs only.

## Copies in your folder

- **Chrome says it can't open the folder.** Chrome refuses a whole drive (`G:\`) and system folders.
  Pick or make a folder inside the drive, for example `G:\My Drive\Shuttle`.
- **"Copy waiting" and "Allow saving to …".** Click the button and choose **Allow on every visit**.
  Chrome offers that from the second time it asks. After that the copies need no click.
- **The drive is not connected or full.** The copy waits, and Shuttle tries again by itself.
- **A video of 4 GB or more failed.** Some drives (FAT32) can't hold files that big. Use **Save file**.

## Your server

- **"Can't reach your server."** Shuttle keeps your videos on this computer and tries again. Check
  your internet connection and the address on **Set up your server**. When the server answers,
  sending goes on by itself.
- **"Your server needs an update."** Your server is older than Shuttle can use. Run the two
  commands in [Update your server](update.md#update-your-server).
- **"Your server is newer than this copy of Shuttle."** Update the extension with the
  [update guide](update.md), then reload it.
- **"Your server is full."** New videos stay on this computer. Delete old videos in the library to
  free space. Shuttle stops at 9 GB, or at less when your other storage buckets share the account, to stay
  inside Cloudflare's free 10 GB for the whole account. Setup works that out (run `npm run update`
  to work it out again).
- **"Your server reached today's free transcript limit."** The rest of the transcript is made after
  the time it shows. Nothing is lost.
- **The owner key is not accepted.** Paste the key exactly as setup printed it, starting with
  `shk_`. If you lost it, make a new one with `npm run setup -- --new-key` in the `server` folder.
- **`npm run setup` stops.** It says what your Cloudflare account still needs and where to click.
  See [If setup stops](../../server/README.md#if-setup-stops).
- **`npm run update` says there is no Shuttle server in this account.** You are signed in to a
  different Cloudflare account, or the server was never made. Run `npx wrangler whoami` to see the
  account. If it is the right one, run `npm run setup`.
- **`npm run update` stops on a database change.** The new version is not put online, and the old
  one keeps working. Run `npm run update` again; if it stops again,
  [open an issue](https://github.com/swarnavspujari/shuttle/issues/new/choose) with what it printed.

## Viewers

- **A viewer sees Cloudflare's error 1027.** Your server used Cloudflare's free 100,000 requests
  for the day. Links work again after 00:00 UTC.
- **A viewer sees "almost ready".** The video is still being sent, or a trim is being put in place.
  It shows the video when that is done.
- **A viewer cannot open a password link.** The page needs JavaScript to check the password. On an
  old phone the check takes a few seconds.

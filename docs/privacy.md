# Privacy

> **Status:** matches the manifest and the data flows of version 0.3.1 (`docs/contracts.md`). Keep
> it in step with them: a change to a permission, a network call or a stored item changes this page
> in the same commit.

## Summary

Shuttle records a browser tab, your screen or a window, or your camera, only when you press
record. The recording stays on your computer and is sent to the server that you run yourself (in
your own Cloudflare account), and to nowhere else. The author of Shuttle runs no server and
receives no data. Shuttle has no analytics, no tracking, no ads and no account. Shuttle does not
work in private (Incognito) windows.

## What stays on your computer

- **Your recordings.** While you record and until you delete them, the video, its poster picture
  and its waveform are kept in the extension's private file storage in your browser (the origin
  private file system). Web pages cannot read it.
- **Your steps and Patterns.** The steps, their pictures (already blurred, see below), the goal and
  the text are kept in the extension's own database (IndexedDB) and file storage.
- **Short audio pieces for the transcript.** Each piece is about 30 seconds. It is deleted from
  your computer as soon as your server has sent back its text. If your server cannot be reached,
  the piece waits until it can. For a video you recorded before you connected a server, **Send
  link** sends the whole saved file instead, and your server makes the transcript from it.
- **Your settings.** For example your choices for the camera, the microphone, the countdown, the
  video quality, new links and email hiding. They are in `chrome.storage.local` and are not synced
  to any account.
- **The words you added to hide.** They are in the extension's own database, not in
  `chrome.storage`, because scripts that Shuttle runs in web pages can read `chrome.storage.local`.
- **The address of your server and its owner key.** The address is in `chrome.storage.local`. The
  owner key is in the extension's own database, so scripts that run in web pages cannot read it.
- **Recording state.** Whether you are recording, and the progress of sending, are kept in session
  storage. It is cleared when the browser closes, and only Shuttle's own pages can read it.
- **The tab preview in the popup.** When the popup opens on a tab, it shows a small picture of that
  tab. The picture is kept only while the popup is open.

You can delete any recording in Shuttle. Deleting removes the local files and records, and removes
the copy on your server too. If the server cannot be reached, the delete waits and is tried again.

## What goes to your own server

Your server is a Cloudflare Worker with private storage (R2) and a small database (D1) in **your**
Cloudflare account. The extension sends it:

| What | Why |
|---|---|
| The video, in parts, while you record, and again after the tidy-up or a trim | So the link works as soon as you stop, and shows the trimmed video |
| The poster picture | The preview of the link |
| The audio pieces | To make the transcript (see below) |
| The transcript and the captions | To show them next to the video |
| The Pattern: `pattern.json`, `pattern.md`, the "Copy for AI" text and the step pictures | To show the steps on the link page |
| The title, and the link settings you chose (password check value, expiry, whether download is allowed) | To run the link |

A link password is never sent as you typed it. The extension turns it into a one-way key first
(PBKDF2, 600,000 rounds), and the server keeps only a fingerprint of that key.

**Transcripts.** Your server makes the transcript with Cloudflare Workers AI, in your own Cloudflare
account. Cloudflare is therefore the host that processes the audio, under the terms of your
Cloudflare account. The server does not store the audio; it keeps the text. Words that you speak
are not hidden from the transcript, so say nothing in a recording that you do not want in it.
The transcript, the captions and the transcript lines in the "Copy for AI" text are the raw speech.
The words of the Pattern's steps (what was said around each step) and the notes and headings you
add are checked the way typed values are: card numbers, codes, email addresses (if you chose to hide
them) and your own words are replaced by `[hidden]` before they go into the Pattern.

**Removing old videos.** This is off unless you turn it on (**Remove videos after** under **Server
storage**, in settings). When it is on, your server deletes the video file of videos older than 1
month, 3 months or 1 year, as you chose, once a day. The steps, step pictures and transcript stay,
and so does the link. You can keep a video by pinning it in the library. Shuttle asks before it
turns the rule on, because a removed video can't be brought back. It sends nothing to anyone else.

**Trims.** When you trim or cut a video that is already on your server, the link stops showing the
video ("almost ready") until the trimmed file is in place. Then the server deletes the old file,
and Shuttle deletes from the server the steps, step pictures and transcript parts inside the parts
you cut. Anyone who opened the link before the trim may have seen the whole video; the review page
says so.

**Who can see a link.** Anyone who has the link can watch, unless you set a password or an expiry,
or turn it off. The link has a random part that cannot be guessed. You can turn a link off or make
a new one in Shuttle.

**Views.** Your server counts how many times a link was opened. It does this without cookies and
without storing an IP address or a browser name: it keeps a short code made from a random value of
the day, the video and the first part of the network address, and it deletes those codes and the
day's random value at the next daily clean-up. Your own views from the extension are not counted.
The only cookie is the one that remembers, for at most 12 hours, that a viewer typed a link's
password.

## Steps and step pictures

While you capture steps, Shuttle reads from the page only what a step needs: the address and title
of the page, the role, label and position of the element you clicked or typed in, what you typed
(after hiding), and a picture of the visible tab. It does not read other page content, cookies,
history or bookmarks.

- **Private values are hidden in the page**, before anything leaves it: passwords (also a password
  field that a "show password" button turned into text), card numbers and card details, one-time,
  security and PIN codes, keys and tokens, email addresses (you can turn this off with **Hide email
  addresses I type** in Options) and fields that match the words you added. Values are checked word
  by word, and at most 80 characters of a typed value are kept. The recorder checks every step
  again with the same rules before it stores it.
- **Addresses lose their secrets.** A user name and password in an address are removed. A query
  parameter whose name or value is private is left out whole (an address never shows
  `?email=[hidden]`). Path parts that look like tokens become `[hidden]`. The part after `#` is
  dropped unless it is a short anchor or an app's page route.
- **Pictures are taken only of the recorded tab while it is in front**: the tab must be the active
  tab of a focused window, checked right before and right after the picture. For a link, a submit
  button or Enter in a form, the picture is taken at the moment you press, before the next page
  replaces it. When the tab is not in front, or the page is too big to work out the blur in time,
  the step has no picture, and it says "No picture" on the review page, in
  the Pattern, in the "Copy for AI" text and on the viewer page.
- **The blur is worked out right before each picture.** The top page works out where the private
  fields are at that moment, including inside frames of the same site. A frame from another site
  is blurred whole. The picture is blurred as soon as it arrives, and only the blurred picture is
  kept. You can blur more of any picture on the review page.
- **Shuttle's own controls and camera bubble are left out of step pictures.** They are hidden for
  the moment of the picture, or, for a picture taken as you press a link, painted over with the
  colours around them.

This hiding is a careful filter, not a promise. Look at the steps before you send a link.

## Network

Shuttle talks to one place only: the server that you run yourself. The address is a setting that
you enter when you set Shuttle up. All network code is in `src/net/`, and no other file may call
`fetch`. The client refuses any address but your server's `/api/` paths, sends no cookies and no
referrer, and does not follow redirects. Shuttle sends nothing to the author or to any third
party. Nothing is loaded from the internet: Shuttle has no remote code, no web fonts and no remote
images.

The content security policy of the extension pages allows connections to `https:` addresses,
because the address of your server is not known when the extension is built, and to
`localhost:8787` for developers who test against a local server. The check in `src/net/` is what
limits the extension to your one server.

## Permissions

| Permission | What Shuttle uses it for |
|---|---|
| `activeTab` | Work on the tab you are on, after you click the Shuttle button or press its shortcut. |
| `scripting` | Put the recording controls and the camera bubble into the tab you record, and watch your clicks while you capture steps (only during a recording). Also, when you press **Check steps** on the review page, look at the tab you pick for the elements the steps name. That script only reads the page and never clicks, types or changes it; the one thing it adds is a frame around what it found, for two and a half seconds. |
| `storage` | Keep your settings and the address of your server. |
| `offscreen` | Run the recorder in a hidden page of the extension, so it keeps recording when the popup is closed. |
| `tabCapture` | Record the tab that you chose. |
| `desktopCapture` | Let you pick a screen or a window to record. |
| `downloads` | Save a video, a Pattern or captions to your Downloads folder when you ask for it. |
| `unlimitedStorage` | Keep long recordings on your computer until they are sent or deleted. |

**Optional access to all sites.** Shuttle asks once, the first time you record a tab with the camera
or step capture on, for permission to keep the camera bubble, the controls and step capture on
every page you visit during the recording. You can say no and recording still works, but on other
sites they are missing until you open the Shuttle popup there. You can take it back in Options
(**Keep camera and controls on every page**): turning it off also removes the access to single sites
that **Check steps** was given, and keeps only the address of your server. **Check steps** asks for
access when you press it, from a click, for the sites in that Pattern only. It reads those pages only while you check. What
it finds, including the addresses of frames it looks through, is shown in the panel and is not saved
or sent anywhere.

**Access to your server.** When you click **Connect** on **Set up your server**, Chrome asks you to
let Shuttle reach the address of your server. Shuttle does not ask for access to any other site.

## Contact

Report a privacy problem as a [vulnerability](../SECURITY.md).

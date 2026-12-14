# Chrome Web Store listing (draft)

Draft text for the store listing of Shuttle 0.1.0. Shuttle is not in the store yet. Keep this file
true to `manifest.json` and [privacy.md](../privacy.md): a change to a permission or a data flow
changes this file in the same commit.

## Name

Shuttle

## Short description

At most 132 characters (this one has 118):

> Record your screen, trim it, and send a private link with a transcript and steps. Your own server, free on Cloudflare.

## Category

Workflow & Planning (alternative: Tools)

## Long description

> Shuttle is a free, open-source screen recorder that you host yourself. Record. Trim. Send.
>
> Record this tab, a screen or window, or just your camera, with your microphone and a camera
> bubble. Trim the start and end, cut out the parts you do not want, and send a private link.
>
> Turn on Capture steps and Shuttle also writes a Pattern: every click and typed field as a short
> instruction with a picture. People can follow it, and Copy for AI turns it into text an AI agent
> can follow. Passwords, card numbers, codes, keys and email addresses are hidden in the steps and
> blurred in the pictures.
>
> Your videos go to your own server, in your own free Cloudflare account, and to nobody else. You
> set it up once with one command. Your server writes the transcript and shows the link page:
> video, transcript and steps. Add a password or an expiry to a link, or turn it off.
>
> Without a server, Shuttle still records, trims, makes Patterns and saves the files to your
> computer.
>
> No account. No analytics. No tracking. The developer receives nothing.
>
> Shuttle is open source under the MIT license: https://github.com/swarnavspujari/shuttle
>
> Limits, honestly: transcripts need your server; in a tab video Shuttle's small control bar is
> part of the video; Chrome only.

## Single purpose

> Shuttle records the user's screen, tab or camera, lets them trim the recording and the steps they
> captured, and sends it as a private link from the user's own server.

## Permission justifications

| Permission | Justification |
|---|---|
| `activeTab` | Gives Shuttle access to the tab the user is on only after they click the Shuttle button or press its shortcut, so it can show a preview of that tab, start recording it and put the recording controls on it. |
| `scripting` | Injects Shuttle's recording controls, camera bubble and step capture into the tab the user chose to record, only while a recording runs. Nothing is injected before the user starts a recording, and no content scripts are declared. |
| `tabCapture` | Records the video and sound of the tab the user chose ("This tab"). |
| `desktopCapture` | Shows Chrome's picker so the user can choose a screen or a window to record ("Screen or window"). |
| `offscreen` | Runs the recorder (media encoding, the camera in screen recordings, cutting trimmed parts) in an offscreen document, so recording continues when the popup closes. |
| `storage` | Keeps the user's settings and the address of their own server in `chrome.storage.local`, and the recording state in `chrome.storage.session`. Nothing is synced. |
| `unlimitedStorage` | Recordings can be large. They stay in the extension's own storage on the user's computer until they are sent to the user's server, saved, or deleted. |
| `downloads` | Saves the video, the step guide or the captions to the user's Downloads folder when they click Save file. |

### Host permissions

The manifest has no `host_permissions` and no content scripts. It has one optional host permission:

| Optional host permission | Justification |
|---|---|
| `<all_urls>` | Requested only at run time, after a click: (1) once, when the user first records a tab with the camera or step capture on, so the camera bubble, the controls and step capture stay with them when the recorded tab moves to another site during that recording; the user can decline and recording still works, and can remove it in Options; (2) for the one address of the user's own server, when they click Connect on the setup page, so the extension can send their videos there. Shuttle never asks for any other site. |

`web_accessible_resources`: Shuttle's in-page frames (controls, camera bubble, countdown), their
styles and icons, with `use_dynamic_url: true`. They are shown only on the tab being recorded.

## Data use disclosures

**What the developer collects:** nothing. The developer runs no server and receives no data.

For the store's data categories, the answer is that Shuttle handles these, and sends them only to
the server address the user entered (a Cloudflare Worker in the user's own Cloudflare account):

| Category | Handled | Where it goes |
|---|---|---|
| Website content | Yes: screen, tab and camera recordings, step pictures, page titles and addresses of recorded steps | The user's computer and the user's own server |
| Audio | Yes: the microphone and the tab's sound in recordings | The user's computer and the user's own server (which makes the transcript with Workers AI in the user's own Cloudflare account) |
| User activity | Yes: clicks and typed values while the user captures steps (private values are hidden first) | The user's computer and the user's own server |
| Authentication information | The owner key of the user's own server, and link passwords as one-way keys | The owner key stays in the extension's database and is sent only to the user's server; a password leaves the browser only as a derived key |
| Personally identifiable information, health, financial and payment information, personal communications, location, web history | Not collected. Values of card, password and code fields are hidden before they are stored. | — |

Certifications:

- Data is not sold to third parties.
- Data is not used or transferred for purposes unrelated to the single purpose.
- Data is not used or transferred to determine creditworthiness or for lending.

Privacy policy URL: `https://github.com/swarnavspujari/shuttle/blob/main/docs/privacy.md`

## Remote code

> No, I am not using remote code. All JavaScript is in the package. The extension pages' content
> security policy is `script-src 'self'`, there is no `eval` or `new Function`, and the only
> third-party file (Mediabunny, MPL-2.0, in `vendor/`) is packaged and pinned by SHA-256. The
> extension only exchanges data (videos, text, pictures) with the user's own server.

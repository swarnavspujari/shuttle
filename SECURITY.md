# Security policy

## Report a vulnerability

Report it privately through GitHub:
[Report a vulnerability](https://github.com/swarnavspujari/shuttle/security/advisories/new). Do not
open a public issue and do not post details in a public place.

Include:

1. The Shuttle version (shown on `chrome://extensions`).
2. The browser, its version and your operating system.
3. The steps that trigger the problem.
4. What you saw and what you expected.

Do not attach a screenshot that shows private data. Describe the data instead.

## Supported versions

Only the latest release gets fixes. If you run an older one, update first and check that the
problem is still there.

## Scope

In scope:

- The extension code in `src/` and `manifest.json`.
- The server code in `server/` (a Cloudflare Worker with R2, D1 and Workers AI), its viewer page,
  and how links, link passwords, uploads and the owner key are protected.
- The release pipeline in `ci/workflows/` (parked until CI is on), `.github/` and `scripts/`, and
  the zip that it builds.
- A way for a web page, another extension or another program to read a recording, a transcript
  or a Pattern, press Shuttle's buttons, send it messages or make it act without a real user
  gesture.
- A way for a viewer to reach a video, file or step picture they were not given, to get past a
  link password, an expiry or a turned-off link, or to see a part of a video that was trimmed out
  after the trim was sent.
- A permission that is broader than the feature needs.
- A statement in the documentation that the code does not meet.

Out of scope:

- Anything that needs code already running on your computer as your user. Such a program can read
  your recordings, your clipboard and your browser profile without Shuttle. The
  [threat model](docs/threat-model.md) lists these residual risks.
- A web page that detects that a recording is running. Shuttle cannot hide that. See the threat
  model.
- Anything shown on screen or said out loud in a video. Shuttle does not blur the video itself.
- Cloudflare's own services. Report those to Cloudflare.
- Findings in a browser or in an operating system. Report those to their vendors.
- Denial of service that a user can end by closing the tab or stopping the recording.

## What to expect

This is a small project with one maintainer.

- You get an acknowledgement within 7 days.
- You get an assessment, or a request for more detail, within 14 days.
- Fixes ship as a new release, and the release notes say what changed. A serious problem gets a
  fix first and a short public note after users had time to update.
- Say in your report if you want credit. Shuttle credits the reporter by name in the release notes
  unless you ask it not to.

The permissions, the data Shuttle handles and the controls that protect them are described in the
[threat model](docs/threat-model.md).

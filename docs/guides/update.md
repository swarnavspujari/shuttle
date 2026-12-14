# Update Shuttle

An extension that you load from a folder does not update itself. You replace the files in the same
folder, then you click **Reload** on the Shuttle card in Chrome.

> **Note:** Read the [release notes](https://github.com/swarnavspujari/shuttle/releases/latest) before you
> update. Chrome does not ask you to approve a new permission of an unpacked extension.

> **Note:** You must keep the same folder. Replace only the files in it. A new folder is a new
> extension with default settings.

## Windows, by hand

1. Download [shuttle.zip](https://github.com/swarnavspujari/shuttle/releases/latest/download/shuttle.zip). Delete an older `shuttle.zip` in **Downloads** first, so the
   new file keeps its name.
2. Open your `Documents\Shuttle` folder. Select all files and folders in it (Ctrl+A) and delete
   them.
3. Right-click `shuttle.zip` in **Downloads**, click **Extract All...**, and extract into
   `Documents\Shuttle`.
4. Open `chrome://extensions` and click **Reload** on the Shuttle card.
5. Click **Details** on the card. The page shows the new version number.

## Windows, one PowerShell block

The block downloads the newest `shuttle.zip`, checks that it is Shuttle, and replaces the files in
`Documents\Shuttle`. It does not change your folder if the download fails.

1. Press the Windows key, type `PowerShell` and press Enter.
2. Copy the block below, click in the PowerShell window and press Ctrl+V. If a box warns you about
   multiple lines, click **Paste anyway**.
3. Press Enter. A green line says "Done. Now click Reload on the Shuttle card."
4. Open `chrome://extensions` and click **Reload** on the Shuttle card.

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $dir = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Shuttle'
  $work = Join-Path $env:TEMP 'shuttle-update'
  $isShuttle = { param($file) (Test-Path $file) -and ((Get-Content $file -Raw | ConvertFrom-Json).name -eq 'Shuttle') }
  $changed = $false
  try {
    if (-not (& $isShuttle "$dir\manifest.json")) { throw "There is no Shuttle at $dir" }
    if (Test-Path $work) { Remove-Item $work -Recurse -Force }
    New-Item $work -ItemType Directory | Out-Null
    Invoke-WebRequest 'https://github.com/swarnavspujari/shuttle/releases/latest/download/shuttle.zip' -OutFile "$work\shuttle.zip" -UseBasicParsing
    if ([Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes("$work\shuttle.zip")[0..1]) -ne 'PK') { throw 'The download is not a zip file' }
    try { Expand-Archive "$work\shuttle.zip" "$work\new" | Out-Null } catch { throw 'The zip is damaged' }
    if (-not (& $isShuttle "$work\new\manifest.json")) { throw 'The download is not Shuttle' }
    $changed = $true
    Get-ChildItem $dir -Force | Remove-Item -Recurse -Force
    Copy-Item "$work\new\*" $dir -Recurse
    Remove-Item $work -Recurse -Force
    Write-Host 'Done. Now click Reload on the Shuttle card.' -ForegroundColor Green
  } catch {
    Write-Host "Stopped: $($_.Exception.Message)" -ForegroundColor Red
    if ($changed) { Write-Host 'Shuttle was only partly updated. Run the block again.' -ForegroundColor Red }
    else { Write-Host 'Your Shuttle folder was not changed.' -ForegroundColor Red }
  }
}
```

The block expects the `manifest.json` name to be exactly "Shuttle". The test builds of the
development repository have another name, so never run the block on one.

## Mac and Linux

1. Download [shuttle.zip](https://github.com/swarnavspujari/shuttle/releases/latest/download/shuttle.zip).
2. Delete the files in your `Shuttle` folder and extract the zip into the same folder.
3. Open `chrome://extensions` and click **Reload** on the Shuttle card.

## Update your server

Shuttle tells you when your server is older than the extension: a quiet note says "Your server needs
an update." in the Shuttle popup and on **Set up your server**. Until you update it, new videos wait
on your computer. The extension update above does not change your server. Open a terminal in the
folder where you cloned Shuttle and run these two commands:

```sh
git pull
cd server && npm install && npm run update
```

`npm install` makes sure the right version of Cloudflare's tool is used. `npm run update` then:

1. finds your database and storage (from the names `npm run setup` saved in `wrangler.local.toml`,
   or by their names in your Cloudflare account if that file is not there);
2. adds the changes the new version makes to your database, only the ones it does not have yet;
3. puts the new version online and waits until it answers.

It keeps your videos, links and secrets, and it makes no new storage, database or secret key. If a
database change fails, it stops and the old version stays online. It does not ask you to sign in
again unless Cloudflare asks.

### When the server is newer than Shuttle

If you updated the server but not the extension, Shuttle says "Your server is newer than this copy
of Shuttle. Update Shuttle to keep sending links." Update the extension with the steps at the top
of this page. Until then, new videos wait on your computer.

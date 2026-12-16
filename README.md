<img src="docs/januslens.svg" width="80" height="80" alt="JanusLens logo">

# JanusLens

**Observe. Compare. Review.**

A live, local-first code review workspace for iterative development.

A [Pacific Wharf project](https://github.com/PacificWharf/JanusLens) · [MIT license](LICENSE) ·
[Technical specification](DEVELOPMENT.md) · [Roadmap](ROADMAP.md)

> **Development status** — The CLI manages servers, listener settings and tracked repositories. The
> browser lets you explore folders, read source, preview Markdown and compare changes against Git or
> a personal review checkpoint. The sidebar updates live while the document stays in place. On
> trusted HTTPS you can [install the workspace](#install-the-web-app) as a standalone app.
> Annotations and logs are planned.

## Try the CLI today

From a checkout with Node.js 26 LTS, run the TypeScript entry point directly. Even the help menu
creates the [default configuration](#configuration) if it is missing.

```sh
node src/cli.ts
node src/cli.ts help track
node src/cli.ts help logs
node src/cli.ts config
node src/cli.ts config --path
node src/cli.ts version
```

With development dependencies installed, `npm run build` produces `dist/cli.js`. Try
`node dist/cli.js help` for the same menu. No server or tracked repository is needed.

| Command                           | Available now                                     |
| --------------------------------- | ------------------------------------------------- |
| `januslens` or `januslens help`   | Show the main menu.                               |
| `januslens help <command>`        | Explain any command, including planned ones.      |
| `januslens start`                 | Start the server and report its address and PID.  |
| `januslens start --insecure`      | Use HTTP for this launch only.                    |
| `januslens status`                | Show every server's protocol, address and status. |
| `januslens stop`                  | Stop all matching servers.                        |
| `januslens restart`               | Stop all and start one with current settings.     |
| `januslens restart --insecure`    | Stop all and start one using HTTP this time.      |
| `januslens track [path]`          | Save the containing Git working-tree root.        |
| `januslens untrack [path]`        | Remove a saved root from the list.                |
| `januslens list`                  | Show tracked names and absolute paths.            |
| `januslens config`                | Print the saved configuration JSON.               |
| `januslens config --path`         | Print only the absolute configuration path.       |
| `januslens config --host <host>`  | Save a listening address or hostname.             |
| `januslens config --port <port>`  | Save a listening port.                            |
| `januslens config --secure true`  | Save the HTTPS preference. Also accepts `false`.  |
| `januslens config --recert`       | Renew the server certificate and key.             |
| `januslens config --recert-ca`    | Replace the CA and server certificates and keys.  |
| `januslens trust [--port <port>]` | Serve the public CA for device setup.             |
| `januslens version`               | Print the package version.                        |

Use `help` and `version` as commands. The flags `--help` and `--version` are unsupported. Successful
commands write to standard output and exit with code 0. Operational failures and unavailable
commands exit with code 1. Invalid usage exits with code 2. Diagnostics go to standard error.

## What changed since I last looked?

Imagine an AI coding agent editing a repository on your workstation while you review from your
phone. You read a 200-line change, then the agent edits three more lines in the same file. A diff
against the last commit shows the whole session again. JanusLens lets you see just those three
edits.

Mark the version on your screen as reviewed to save a **checkpoint** in that browser. If a new edit
arrives while you read, the diff stays in place. Refresh when you're ready and compare against the
version you actually saw. No intermediate commit or special integration is required. The same
workflow applies to edits made by a person, an editor or any coding agent.

### Review one file at a time

1. Open a file in Source, Rendered or Diff and choose **Mark reviewed**. The checkpoint holds the
   exact source you saw, including the Markdown behind a preview. In a staged diff, you accept the
   staged version. Any further edits on disk stay in the review queue.
2. Watch **Changes** for edits and commits. Open a changed file to see **Review checkpoint**
   compared with the working file. You can switch to any Git comparison in **Diff**.
3. Choose **Mark reviewed** again to replace the checkpoint with the displayed target. **Clear
   checkpoint** removes it and resets Diff to **Working tree vs. HEAD**.

In Explorer and Changes, **○** means unreviewed, **✓** means the working file matches your
checkpoint and **↻** means it changed since review. **?** means JanusLens couldn't verify the file.
Git decorations and counts are independent. Turn on **Hide reviewed files** in Changes to keep
outstanding work visible. A further edit brings the file back, even if Git is clean. The same
checkpoint workflow works for untracked and ignored files.

When a new commit records the exact reviewed version, JanusLens clears the redundant checkpoint.
Later edits remain visible against `HEAD`. Unrelated commits and different committed contents keep
the checkpoint. Automatic checks examine the current tip on load, live updates and refresh. They
don't search intervening history. Renaming a file leaves its checkpoint at the old path.

### Planned review tools

- Browse history, compare selected commits or inspect the latest commit.
- Move directly to the previous or next changed file without losing your place.
- Leave personal notes and mark multiple displayed versions reviewed together.

## Track repositories

These commands work with the server stopped. With Git on your PATH, run `januslens track` from any
directory inside a working tree. You can also pass a relative or absolute path to a directory or
file. Quote paths containing spaces.

```sh
januslens track
januslens track "../Example Project/src/index.ts"
januslens list
januslens untrack "../Example Project"
```

JanusLens saves each working-tree root once. `list` shows names and absolute paths in saved order
and marks redirected roots or missing and inaccessible `.git` entries as `[unavailable]`. If a
repository has moved or been deleted, pass its saved root path to `untrack`. Without a path,
`untrack` uses the current repository. Repeating either operation on the same working tree is
harmless.

Tracking changes only the [configuration](#configuration). Repository files stay untouched.
Connected browsers pick up changes to the repository list automatically.

## Run the server

> **Trusted networks only.** The default `0.0.0.0:9448` listens on every IPv4 interface without
> authentication. Anyone who can reach the server can see its name, version, PID and uptime, plus
> tracked repository names, absolute paths, branches, commit IDs and directory listings. **They can
> also read file contents, including hidden and Git-ignored files** such as `AGENTS.md` and `.env`
> that may contain secrets. **Show ignored files** only changes the listing. It offers no access
> control. For local access only, run `node src/cli.ts config --host 127.0.0.1` before starting.

With the CLI linked, run `januslens start` from any directory. From a checkout with dependencies
installed, use `node src/cli.ts start` or, after building, `node dist/cli.js start`.

**HTTPS is the default.** Startup waits for the listener, prints its protocol, address and process
ID (PID), then releases the terminal. Closing the terminal leaves the detached server running. On
first use, [verify and trust the public CA](#local-certificates) on each reviewing device. Open
[https://127.0.0.1:9448/](https://127.0.0.1:9448/) on the same machine. From a phone, use the
server's reachable hostname or IP address in place of `127.0.0.1`. The bind address `0.0.0.0` means
all IPv4 interfaces and is excluded from the certificate.

For a single unencrypted session on a trusted network, use `januslens start --insecure`. An existing
listener keeps its protocol. To replace **all** running instances with one HTTP server, use
`januslens restart --insecure`. Both commands leave the saved preference unchanged. HTTPS startup
errors are reported directly and never trigger an automatic switch to HTTP.

You can run several servers. Change the saved port and run `januslens start` again to launch another
one. Earlier instances keep their original listening address and port. If the port is occupied,
JanusLens checks `/api/status` and reports the existing JanusLens server or a port conflict. It
never picks another port automatically.

### Explore a repository

Open **Settings** with the gear in the upper right to choose a repository. The menu shows each
repository's full path below its name. A checkmark identifies the current one. The viewer remembers
your selection in this browser and opens the first available repository if the saved one is
unavailable.

Open the sidebar with the button beside the logo. The repository name and branch appear above
Explorer and Changes. On desktop, drag its right edge to resize it or focus the divider and use the
arrow keys. On a phone, select a file, tap outside the drawer or use the close button to dismiss it.

- **Explorer** lists folders first. Expand one to load its direct children. Hidden and ignored files
  are visible by default. A dot marks folders with changes. Git metadata stays hidden.
- **Changes** lists files reported by Git. Select a file in either view to read its current
  working-tree contents in **Source** or compare versions in **Diff**.

Explorer marks modified (`M`), added (`A`), untracked (`U`), deleted (`D`), renamed (`R`),
conflicted (`!`) and ignored (`I`) entries. Deleted paths remain visible with a strikethrough. A
**Staged** label marks index changes. A separate **Unstaged** marker shows any subsequent edit.

**Settings** shows the absolute path, branch, abbreviated HEAD commit and change counts. Each
changed file appears once. If you stage a change and then edit the file again, the row shows both
changes and counts toward both **Staged** and **Unstaged**. Renames include the previous path.
Untracked files and merge conflicts have their own labels and counts.

### Live updates

Run `januslens track` in a Git working tree to add it to the selector. Changes to files, the Git
index, commits and branches update the sidebar, open folders and review indicators automatically. If
the source, Markdown or comparison you're reading changes, **New changes available** lets you choose
when to refresh. Until then, **Mark reviewed** still saves the version on screen.

The header shows the repository's directory name and current branch. The browser tab also shows the
selected filename. The dot in the header shows the connection state. Green means connected, amber
means reconnecting and red means disconnected. Wider screens also show the label. After an
interruption or a return from the background, JanusLens reconnects and checks for missed changes.
**Settings → Refresh** works whenever the server is reachable, even if the WebSocket is down. It
reloads the repository list, Git status, open folders and active document.

JanusLens watches ignored files such as `AGENTS.md`. It skips `node_modules`, `dist`, `coverage`,
`.next` and `.cache` to reduce filesystem activity. You can still browse those directories. Use
**Refresh** for skipped paths or when a filesystem misses an event.

### Read a file

The breadcrumb opens at the filename. Scroll it sideways to inspect parent folders. Git status stays
visible. On the narrowest screens, `S·M` means a staged modification and `W·M` means an unstaged
modification.

Switch views and **Mark reviewed** (checkmark) directly in the toolbar. When space is tight, open
**More file controls** (•••) for the checkpoint time, **Clear checkpoint** and the tools available
in the current view. You can also manage code size and wrapping in **Settings**.

Use **−** and **+** to adjust the code size from 8 to 24 px. The default is 14 px. **Wrap lines**
starts on for phones and off for wider screens. With wrapping off, scroll sideways inside the code
pane. Each source line has one number even when it wraps. Select text to copy a passage or use
**Copy entire file** to copy the original text without line numbers. Browser clipboard permissions
may limit copying.

Open a PNG, JPEG, GIF, WebP or SVG to see it fitted to the viewer. For SVG, switch between
**Rendered**, **Source** and **Diff**. Reviewing an SVG saves its source. Raster images support
preview and Git's binary change notice only.

JanusLens reads regular UTF-8 text files and supported images up to 1 MiB. It skips symbolic links,
Git metadata and other binary files. Deleted files remain listed until Git stops reporting the
deletion. Highlight.js runs locally. Unsupported languages and large text use plain text. Files over
50,000 lines within the size limit can still be copied in full.

### Compare changes

Select **Diff** to compare the selected file. If you stage an edit and then make another change, use
the comparison menu to see what each step contributed. Both menus support arrow keys and typing the
start of a name. Press Enter to select or Escape to dismiss.

| Comparison                          | What you see                                             |
| ----------------------------------- | -------------------------------------------------------- |
| **Working tree vs. HEAD** (default) | The net change from the last commit to the file on disk. |
| **Unstaged**                        | Changes on disk relative to the Git index.               |
| **Staged**                          | Changes in the Git index relative to the last commit.    |
| **Review checkpoint** (when saved)  | Edits on disk since the version you reviewed.            |

Green lines are additions and red lines are deletions. Stronger shading marks changed words. The two
gutters show old and new line numbers. Expand a gap to read more than three lines of context. On
wider screens, try **Side by side**. Diff uses your source size and wrapping settings. The
comparison stays selected as you move between files. For Markdown, Diff compares the source.

Untracked files appear as additions in both working-tree comparisons. Before the first commit,
`HEAD` comparisons start from an empty tree. Select a deleted file to see the removed lines.
Git-detected renames show both paths. Ignored untracked files and unresolved conflicts have an
explanation in Diff. Use Source to inspect their working files.

Each version has a 1 MiB limit. Binary changes show a notice. JanusLens compares raw Git contents
and working files, so line endings or Git filters can produce differences from command-line diffs.

### Read Markdown

Markdown files open in **Rendered** by default. Switch to **Source** for the original text and line
numbers. JanusLens remembers the view in this browser. Switching uses the same loaded file, and
**Copy entire file** always copies the Markdown source. Use **Settings → Refresh** to load edits
from disk.

The dark preview supports GitHub Flavored Markdown, including tables, strikethrough, read-only task
lists and syntax highlighting for labeled code fences. Scroll wide tables and code blocks sideways.
Relative file links open in this workspace. HTTP and HTTPS links open in a new tab when you follow
them.

Images may come from the same repository, including ignored directories. JanusLens blocks remote
images and shows a placeholder for blocked, missing or unsupported images. Local images share the 1
MiB file limit. Supported formats are PNG, JPEG, GIF, WebP and SVG.

### Read-only repository endpoints

Open [the repository list](https://127.0.0.1:9448/api/repositories) on the server machine using the
default port. `GET /api/repositories` lists each saved root with its `id`, `name`, absolute `path`
and `available` flag. Missing repositories stay in the list.

Use that `id` in `GET /api/repositories/:id/status` to see the branch, HEAD commit and changed files
as JSON. Each file has separate staged and unstaged changes, untracked and conflict flags, and the
original path for a rename. See the
[response fields](DEVELOPMENT.md#repository-status-api-implemented).

`GET /api/repositories/:id/tree` lists the root. Add `?path=src/cli` to list a particular directory
relative to it. The response includes ignored entries regardless of browser preferences. Symbolic
links appear as leaves. The explorer never follows them.

`GET /api/repositories/:id/file?path=src/cli.ts` returns the relative `path`, original text
`content`, SHA-256 `contentId` and Git `ignored` flag.
`GET /api/repositories/:id/image?path=docs/januslens.svg` returns image bytes for supported files.

`GET /api/repositories/:id/diff?path=src/cli.ts&mode=working` returns the selected text versions or
a comparison state. The other Git modes are `unstaged` and `staged`.
`GET /api/repositories/:id/versions?path=src/cli.ts&head=1` supplies working and committed content
identifiers. Only the browser compares checkpoints. URL-encode file paths. All repository endpoints
read the current configuration, so tracking or untracking takes effect on the next request.

### Manage running servers

`januslens status` lists all visible JanusLens servers across ports, including foreground servers.
It reports each PID, listener address, protocol, version and uptime when available, and flags
missing listeners or unresponsive endpoints.

Both `status` and duplicate startup checks detect HTTP and HTTPS independently of your saved
`secure` setting. For HTTPS, the CLI verifies the listener against your current JanusLens `ca.crt`.
After `config --recert-ca`, a server still using the old certificate will fail verification until
restarted. You can still use `stop` or `restart`.

**`januslens stop` and `januslens restart` affect every matching process on the machine.** The CLI
uses the process title or Node server command line. An unrelated process with the same name could
also be stopped. Review `januslens status` first if you share the machine.

- `stop` sends SIGTERM and waits for exit. Running it again is harmless.
- `restart` waits for all matches to exit, then starts **one** detached server with the current
  settings. A shutdown failure prevents startup.

Linux and macOS use `ps` for discovery and `lsof` for listener details. Windows uses PowerShell with
CIM and `Get-NetTCPConnection`. OS permissions can limit visibility and termination. Windows may
terminate a server immediately. On Linux and macOS the server drains active HTTP requests.

### Foreground development

For an interactive server, run the following from the checkout.

```sh
npm run dev
```

Foreground and detached servers use the same settings. The viewer, API and WebSocket share one port,
using HTTPS and WSS by default. Press Ctrl+C to stop just the foreground process.

### Network access

There is no login, account system or role separation. **Anyone who can reach the server can read
exposed repositories**, including ignored files and the index and HEAD contents of changed or
deleted files. The planned browser configuration interface will also allow them to add other Git
repositories accessible to the server process.

Choose a listening address and network access rules appropriate for the machine. For mobile review,
use the server's reachable LAN address and port on a network you trust. JanusLens will never set up
port forwarding, UPnP or public tunnels. You are responsible for securing any external access.

Connect directly on the listening port using an IP address, `localhost`, the machine's hostname, its
`.local` name or the configured listener hostname. Browser WebSockets require a matching origin.
Other LAN aliases and reverse proxies are outside this direct-access setup.

## Planned installation and use

The targets are Linux, Windows and macOS with Node.js 26 LTS, npm and Git. The package and
executable are both named `januslens`. This example installs the CLI globally, tracks the current
repository, lists tracked repositories and starts the server.

```sh
npm install -g januslens
januslens track
januslens list
januslens start
```

For temporary execution, `npx januslens` will show help and `npx januslens start` will start the
server. The following operations are planned.

| Command                  | Intended behavior                                                         |
| ------------------------ | ------------------------------------------------------------------------- |
| `januslens logs [count]` | Show the most recent 20 entries by default, or up to the requested count. |
| `januslens logs all`     | Show all retained entries.                                                |
| `januslens monitor`      | Follow new log messages over WebSockets.                                  |

### Planned diagnostics

The server will keep a circular buffer in memory, limited to 1,000 entries or 1 MiB, whichever comes
first. It will discard the oldest entries first and lose all log history on shutdown. There will be
no automatic log files, rotation or logging settings.

Expect `INFO`, `WARN` and `ERROR` messages, with repeated errors deduplicated and rate-limited.
Routine filesystem events, Git refreshes, HTTP requests, WebSocket messages, source code, file
contents and review checkpoints stay out of the log.

The server will use its application port for HTTP log retrieval and WebSocket streaming. Multiple
clients will be able to monitor simultaneously. Ctrl+C will disconnect just that monitor. To keep a
copy yourself, redirect or pipe the output in a compatible shell.

```sh
januslens logs all > debug.log
januslens monitor >> debug.log
januslens monitor | tee -a debug.log
```

## Configuration

Run `januslens config` to see the file exactly as saved, including extra properties and original
formatting. Both display commands work with malformed JSON.

**If a script expects a file path, change `januslens config` to `januslens config --path`.** The
latter prints only the absolute path followed by a newline.

`secure` defaults to `true` even when an older configuration omits it. Use
`januslens config --secure false` to start in HTTP mode by default or
`januslens config --secure true` to restore HTTPS. These settings apply on the next launch.

Set the host, port and HTTPS preference separately or save them in one atomic update.

```sh
januslens config --host 127.0.0.1
januslens config --port 9448
januslens config --secure false
januslens config --host 127.0.0.1 --port 9448 --secure true
```

These commands save settings without starting a server. Use `--path` by itself. If any setting is
invalid, nothing is saved. If the existing file is invalid, use `januslens config --path` to locate
it and repair it in your editor.

| Platform | Configuration file                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------------------------- |
| Linux    | `$XDG_CONFIG_HOME/januslens/config.json` or `~/.config/januslens/config.json` if the variable is unset, empty or relative |
| Windows  | `%APPDATA%\januslens\config.json`                                                                                         |
| macOS    | `~/Library/Application Support/januslens/config.json`                                                                     |

Global npm installation attempts to create the file. If installation scripts are skipped or the file
is missing, the CLI creates the directory and file on first use. Installation, upgrades and repeated
runs leave existing files untouched. New files contain these defaults.

```json
{
    "host": "0.0.0.0",
    "port": 9448,
    "secure": true,
    "tracked": []
}
```

### Configuration rules

The file must contain a JSON object. Missing settings use the defaults above. An explicit `null` is
invalid for any known setting.

- `host` accepts an IPv4 address, an IPv6 address without brackets or a hostname such as
  `localhost`. Keep the port separate.
- `port` must be a JSON integer from 1 through 65535.
- `secure` must be the JSON boolean `true` or `false`, without quotes.
- `tracked` must be an array of absolute paths for the machine running JanusLens. Repeated identical
  paths count once, in order of first appearance.

The reader keeps extra properties separate and leaves the file unchanged, even on errors. It checks
syntax without looking up the host, opening a port or accessing the listed paths.

The configuration service validates changes and skips saves when the effective settings are
unchanged. A save preserves extra properties and replaces the file in one step. Simultaneous edits
can still overwrite one another.

### Local certificates

Global npm installation attempts to create a private `certificates` directory beside `config.json`.
Local installs skip this step. HTTPS startup initializes missing certificates and reuses valid
pairs. No external certificate tool is required and JanusLens leaves system and browser trust stores
alone.

| File         | Purpose                                          |
| ------------ | ------------------------------------------------ |
| `ca.crt`     | Public JanusLens CA certificate                  |
| `ca.key`     | Private signing key for this CA                  |
| `server.crt` | Server certificate for local names and addresses |
| `server.key` | Private server key                               |

**Keep both private keys on the server.** Never copy them to reviewing devices or commit them to
Git. JanusLens excludes its certificate directory from repository views even when a parent directory
is tracked. Other ignored files can still expose secrets.

#### Set up a reviewing device

1. On the server machine, run `januslens trust` on a trusted network. It prepares the certificates
   if needed and prints a temporary HTTP address and SHA-256 fingerprint.
2. On the reviewing device, open that address and download `ca.crt`. If the hostname does not
   resolve, use the server's reachable IP address with the same port.
3. **Compare the downloaded certificate's SHA-256 fingerprint with the server terminal** before
   manually installing it as a trusted CA. The page uses unencrypted HTTP, so the page alone cannot
   verify the download. If you cannot verify the fingerprint, stop and use a trusted transfer
   channel.
4. Press Ctrl+C in the terminal when finished. This stops only the trust server. Open the workspace
   over HTTPS on its usual port.

You may need to restart your web browser for it to recognize the new certificate.

The temporary server uses the configured `host` and port 9449. A loopback-only host limits setup to
that machine. Use `januslens trust --port 9450` to choose another port without changing settings.
You can run it alongside the workspace or while the workspace is stopped. It serves only the setup
page and the public CA as they were at startup. Restart the command after replacing the CA.

For manual transfer, use `januslens config --path` to locate the configuration directory and copy
only `certificates/ca.crt`. To display the fingerprint, run this from the server's `certificates`
directory.

```sh
node -p "new (require('node:crypto').X509Certificate)(require('node:fs').readFileSync('ca.crt')).fingerprint256"
```

#### Certificate coverage and renewal

The server certificate covers the server's hostname, `localhost`, loopback and local interface
addresses present at issuance, including virtual interfaces. Use a name your device can resolve. If
a new address is missing, run `januslens config --recert` with that interface active, then restart
the server. The reviewing device's own address needs no entry.

Upgrades preserve valid certificates. If a server file is missing, initialization issues a new
server pair under the same CA. If the CA is incomplete or invalid, restore the original matching
`ca.crt` and `ca.key` from a secure backup to preserve device trust.

**To renew the server certificate**, run `januslens config --recert`. Use this after a hostname or
IP address changes, or when the server certificate expires. JanusLens generates a fresh server key
and certificate using the current settings and network addresses. The CA stays the same.

**To replace the CA**, run `januslens config --recert-ca` in an interactive terminal. This replaces
both certificates and both keys. Confirm with `y` or `yes` only if you intend to install the new
`ca.crt` on every reviewing device. Press Enter to cancel and keep the existing files. Piped input
cannot authorize a replacement.

Use each command on its own. If the store is empty, either command creates both pairs without
prompting. Neither command restarts a server or changes device trust. Restart running HTTPS servers
to load new certificates.

### Browser storage and planned settings

Changes to tracked repositories take effect while the server runs. Restart the server to use a new
host, port or protocol. Editing settings in the browser is planned.

The viewer uses localStorage for this site's selected repository, sidebar mode, desktop width and
visibility, ignored and reviewed filters, Markdown view, code size and wrapping. Expanded folders
and the selected file are saved separately for each repository. The viewer still works with storage
disabled, but preferences may be lost.

IndexedDB keeps one checkpoint per repository and path in this browser profile for the current site.
Returning to the same scheme, hostname and port restores reviews across browser and server restarts.
HTTP and HTTPS have separate storage even on the same host and port. Switching to HTTPS will leave
your preferences and checkpoints at the original HTTP address. JanusLens will not migrate them.
**Reviewed contents, including ignored files that may contain secrets, remain on this device.** The
browser never sends saved versions to JanusLens. There is no account or synchronization. Clearing
site data can erase reviews. Allow browser storage and check available space if a save fails.

## Install the web app

1. [Trust the local CA](#set-up-a-reviewing-device) on the reviewing device. Open the **workspace**
   at its usual HTTPS address (default port 9448). Resolve any certificate warnings first.
2. In the browser menu or address bar, choose **Install app**. If your browser uses the Share menu,
   choose **Add to Home Screen** and enable **Open as Web App** if offered.
3. Launch JanusLens from the home screen or app launcher. Choose **Open in window** if prompted. The
   same workspace supports portrait and landscape with no extra navigation bar.

Installation is optional. Menu names and availability vary by browser and platform. HTTP and
browsers without installation support still provide the normal website. JanusLens never prompts you
to install.

Use the same protocol, hostname and port to keep the same browser origin. Installation leaves
preferences and checkpoints intact. Some platforms give installed apps separate storage, so an
installed app may start with different settings and reviews.

After the first successful HTTPS visit and service worker setup, opening JanusLens while the server
is unreachable shows **Server unavailable** and the server address. Tap **Reconnect** or wait for
the automatic retry every 10 seconds. Once the server responds, the workspace opens automatically.
If the server disconnects while you’re reading, the current document stays visible. If you select
another file while offline, JanusLens shows **Server unavailable** and retries your latest selection
when it reconnects.

Only the offline screen is saved for offline use. Each launch requests the current workspace from
the server. Repository data, API responses, scripts and stylesheets for the workspace are never
stored by the service worker. Offline code review is unavailable.

## Possible future work

Ideas beyond the initial release include line-level notes, consolidated feedback export for coding
agents, checkpoint history, a commit graph, file and repository-wide code search, a recent activity
timeline, richer rendered Markdown comparisons and optional Git management or repository editing
tools. None are release commitments.

## FAQ

### Does JanusLens support light mode?

No.

### Will light mode be added in a future release?

No.

### Can I submit a pull request implementing light mode?

Developers who work in light mode are monsters, and this project does not support that kind of
savagery.

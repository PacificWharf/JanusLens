<img src="https://raw.githubusercontent.com/PacificWharf/JanusLens/main/docs/januslens.svg" width="80" height="80" alt="JanusLens logo">

# JanusLens

**Observe. Compare. Review.**

A live, local-first code review workspace for iterative development.

A [Pacific Wharf project](https://github.com/PacificWharf/JanusLens) ·
[MIT license](https://github.com/PacificWharf/JanusLens/blob/main/LICENSE)

## What changed since I last looked?

You review a 200-line change on your phone and tap **Mark reviewed**. A coding agent edits three
more lines on your workstation. A Git diff against the last commit still shows the whole change.
**JanusLens lets you see just those three edits.**

Your browser saves the exact version you reviewed as a **checkpoint**. When the file changes, the
sidebar updates live and the document stays in place. Refresh when you're ready to compare the
latest edits with your checkpoint.

JanusLens runs on the machine with your Git working trees. Open it in a mobile or desktop browser to
explore files, read highlighted source, preview Markdown and images, and compare changes. It works
with any editor or coding agent, without intermediate commits or plugins. Repository access is
read-only.

[Quick start](#quick-start) · [Device setup](#set-up-a-reviewing-device) ·
[Review workflow](#review-one-file-at-a-time) · [Install the web app](#install-the-web-app) ·
[CLI reference](#cli-reference) · [Configuration](#configuration)

## Requirements and compatibility

On the machine hosting your repositories, install **Node.js 26.13.0 or later**, npm and Git. Make
sure `git` is on your PATH. JanusLens generates its own HTTPS certificates without external
certificate tools.

- **Linux and macOS** use `ps` to discover servers and `lsof` to identify listening ports.
- **Windows** uses Windows PowerShell with CIM and `Get-NetTCPConnection` for server management and
  filesystem ACLs to protect private keys.

Use a modern web browser on the reviewing device. Allow browser storage to keep preferences and
review checkpoints.

We've tested the server on **Ubuntu 24.04 LTS** with Node.js 26.15.0 and Git 2.43.0, and the
workspace in **desktop Chromium** and on a **physical Android device**. JanusLens also targets macOS
and Windows. Native testing on those systems and browser testing on iOS and Safari are pending.

## Quick start

> **Use JanusLens only on a trusted network.** The default listener, `0.0.0.0:9448`, accepts
> connections on every IPv4 interface. HTTPS encrypts the connection. There is no login. Anyone who
> can reach the server can read tracked repositories, including hidden and Git-ignored files such as
> `.env` and `AGENTS.md`, and staged or deleted files available through Git. Check for secrets
> before tracking a repository.

Install the CLI on the machine where you develop.

```sh
npm install -g januslens
```

For access **only from that machine**, run `januslens config --host 127.0.0.1` before starting. For
phone access on a trusted network, keep the default host or bind to a reachable LAN address.

Run these commands inside the Git repository you want to review.

```sh
januslens track
januslens start
januslens trust
```

`start` launches the HTTPS workspace in the background. `trust` serves a temporary setup page while
the command runs. Complete the steps below once per reviewing device.

### Set up a reviewing device

1. On the reviewing device, open the HTTP address printed by `januslens trust`. The default setup
   port is **9449**. If the hostname doesn't resolve, use the server's reachable IP address.
2. Download the public CA certificate, named `januslens-<hostname>-ca.crt`. Compare its SHA-256
   fingerprint with the one in the **server terminal**. The setup page uses unencrypted HTTP, so the
   page alone cannot verify the download. If you cannot verify a match, stop and use a trusted
   transfer channel.
3. Only if the fingerprints match, install the public certificate as a trusted certificate authority
   (CA) in the device's certificate settings. You may need to restart your web browser for it to
   recognize the new certificate.
4. Press Ctrl+C in the terminal to stop the setup page. The workspace keeps running.
5. Open the workspace using the same hostname or IP with **HTTPS** and port **9448**. For example,
   if setup was at `http://workstation:9449/`, open `https://workstation:9448/`. On the server
   itself, open [https://127.0.0.1:9448/](https://127.0.0.1:9448/). Resolve any certificate warnings
   before reviewing code.

Use **Settings** (the gear icon) to switch repositories. Open **Changes** to choose a file and
**Diff** to review it. Run `januslens status` to see running instances and `januslens stop` to stop
**all** of them.

For temporary use without a global installation, run `npx januslens help`, `npx januslens track` or
`npx januslens start`. Both installation methods use the same per-user settings.

## Review one file at a time

1. Open a text file in Source, Rendered or Diff and choose **Mark reviewed**. The checkpoint holds
   the exact source you saw, including the Markdown behind a preview. In a staged diff, you accept
   the staged version. Any further edits on disk stay in the review queue.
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

### Where reviews live

IndexedDB holds one checkpoint per repository and file path. **Reviewed contents, including ignored
files that may contain secrets, remain on the reviewing device.** JanusLens never sends checkpoints
to the server or synchronizes them between devices. Clearing site data can erase them.

The browser remembers your repository, selected files, expanded folders, sidebar layout, filters,
Markdown view, font size and line wrapping in localStorage. Use the same browser profile, protocol,
hostname and port to return to your reviews and preferences. Switching from HTTP to HTTPS or from a
hostname to an IP address creates a different browser origin.

## Install the web app

For more reading space, install JanusLens as a standalone Progressive Web App (PWA).

1. [Trust the local CA](#set-up-a-reviewing-device) and open the workspace over HTTPS.
2. In the browser menu or address bar, choose **Install app**. If your browser uses the Share menu,
   choose **Add to Home Screen** and enable **Open as Web App** if offered.
3. Launch JanusLens from the home screen or app launcher. Choose **Open in window** if prompted.

If you use several servers, look for the machine's hostname on the home screen. For example, a
server named `workstation` suggests **workstation** as its short label and **workstation —
JanusLens** as its full name, even when you connect by IP address. Your browser controls when an
existing installation picks up the new name.

You can keep using the website over HTTP or HTTPS without installing it. Installation leaves
preferences and checkpoints intact, though some platforms give installed apps separate storage.

After the first successful HTTPS visit and service worker setup, opening JanusLens while the server
is unreachable shows **Server unavailable**. Tap **Reconnect** or wait for the automatic retry every
10 seconds. The service worker saves only the offline screen. It never caches repositories, API
responses or workspace assets for offline review.

If the server disconnects while you're reading, the current document stays visible. If you select
another file while offline, JanusLens retries your latest selection when it reconnects.

## Browse and compare files

Choose a repository in **Settings**. Each entry shows its full path so you can distinguish projects
with the same name. The header shows the current repository and branch. Open the sidebar with the
button beside the logo.

- **Explorer** shows the working tree, including hidden and ignored files. Expand a folder to load
  its contents. **Show ignored files** only changes what you see in the sidebar.
- **Changes** lists Git changes and files changed since review. A file with both staged and unstaged
  changes appears once and counts toward both totals. **Settings** shows the branch, abbreviated
  HEAD commit and change counts.
- **History** lists commits reachable from the current branch or detached HEAD. Choose **Load more
  commits** for older entries. Select a commit to see its full message, author, date, hash and
  changed files without leaving your open document. Each file shows its change type and line counts
  when available. Select a changed file to open its commit diff. **Back to history** restores your
  place in the list. If the branch tip moved, you'll see the newest page instead.

Look for modified (`M`), added (`A`), untracked (`U`), deleted (`D`), renamed (`R`), conflicted
(`!`) and ignored (`I`) files. On narrow screens, `S·M` means a staged modification and `W·M` means
an unstaged modification.

Open a working file and use the **Previous changed file** and **Next changed file** arrows in the
toolbar to move through the visible **Changes** list without reopening the sidebar. Both arrows skip
files hidden by **Hide reviewed files** or **Hide unchanged moves**. If marking a file reviewed
hides it, the document stays open. You can still step to the nearest visible file in either
direction. The arrows disappear when there's nowhere to go. In Diff, your Git comparison stays
selected. Moving between files never marks them reviewed.

After a folder reorganization, turn on **Hide unchanged moves** in **Changes** to focus on edits.
JanusLens labels a rename with unchanged contents and file mode **Move only** and shows the old
path. You can mark a moved text file reviewed from **Source** or **Diff**, even when no lines
changed. The checkpoint is saved under the new path. The filter appears only when the selected
repository has unchanged moves. Your browser remembers the setting even while the filter is hidden.
The filter leaves Explorer, totals and review checkpoints alone.

Before staging, JanusLens can pair a deleted file with an untracked file when their bytes match
exactly. This works for moves, renames or both. Matching requires a unique pair of regular files
within the 1 MiB viewing limit and no staged changes to either path. If you edit the moved file or
there are several possible matches, the deletion and new file stay visible separately. Once staged,
Git can also recognize renames with edits.

### Live updates

Edits, staging, commits and branch changes update the sidebar and review indicators automatically.
When **New changes available** appears, refresh when you're ready. Until then, **Mark reviewed**
still saves the version on screen.

The connection dot is green when connected, amber while reconnecting and red when disconnected.
JanusLens checks for missed changes after reconnecting. **Settings → Refresh** reloads the
repository list, Git status, open folders and active document even if the WebSocket is down.

JanusLens watches ignored files such as `AGENTS.md`. It skips `node_modules`, `dist`, `coverage`,
`.next` and `.cache` to reduce filesystem activity. You can still browse these folders and refresh
manually.

### Read source and preview images

**Source** shows line numbers and local syntax highlighting. Adjust the code size from 8 to 24 px in
**Settings** or the toolbar. The default is 14 px. **Wrap lines** starts on for phones and off for
wider screens. On small screens, open **More file controls** (•••) for additional actions. **Copy
entire file** copies the original text without line numbers.

Open a PNG, JPEG, GIF, WebP or SVG to see it fitted to the viewer. For SVG, switch between
**Rendered**, **Source** and **Diff**. Reviewing an SVG saves its source. Raster images support
preview and Git's binary change notice only.

### Compare changes

Choose **Diff** and select the comparison you want.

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

Unpaired untracked files appear as additions in both working-tree comparisons. Before the first
commit, `HEAD` comparisons start from an empty tree. Select a deleted file to see the removed lines.
Renames show both paths. Ignored untracked files and unresolved conflicts have an explanation in
Diff. Use Source to inspect their working files.

In **History**, opening one commit compares it with its first parent. The initial commit starts from
**Empty tree**.

To compare any two commits, choose **Compare commits** in History. Select the **base** first, then
the **target**. You can load older pages between selections. The list shows the net changes from
base to target. A file edited and then restored to its original contents drops out of the list if
its path and mode also match.

Choose **Swap** to reverse direction, or tap **Base** or **Target** to replace just that commit.
Select a file to open its diff. The arrow above the diff shows the direction of the open comparison.
Use **Previous changed file** and **Next changed file** to step through that commit or comparison in
list order. The arrows stay with the open comparison even if you browse other commits in the sidebar
or a new commit arrives. Open a file in **Explorer** or **Changes** to return to working files and
checkpoint controls.

JanusLens compares raw Git contents with files on disk. Line endings or Git filters can produce
differences from command-line diffs.

### Read Markdown

Markdown opens in **Rendered** by default. Switch to **Source** for the original text or **Diff** to
compare the source. JanusLens remembers your preferred reading mode. **Copy entire file** always
copies the original Markdown.

The preview supports GitHub Flavored Markdown, including tables, task lists and highlighted code
fences. Relative file links open in the workspace. HTTP and HTTPS links open in a new tab when you
follow them. JanusLens sanitizes the preview and loads images only from the same repository.

## CLI reference

| Command                           | Available now                                     |
| --------------------------------- | ------------------------------------------------- |
| `januslens` or `januslens help`   | Show the main menu.                               |
| `januslens help <command>`        | Explain a command and its options.                |
| `januslens start`                 | Start the server and report its address and PID.  |
| `januslens start --insecure`      | Use HTTP for this launch only.                    |
| `januslens status`                | Show every server's protocol, address and status. |
| `januslens stop`                  | Stop all matching servers.                        |
| `januslens restart`               | Stop all and start one with current settings.     |
| `januslens restart --insecure`    | Stop all and start one using HTTP this time.      |
| `januslens track [path]`          | Save the containing Git working-tree root.        |
| `januslens untrack [path]`        | Remove a saved root from the list.                |
| `januslens list`                  | Show tracked names and absolute paths.            |
| `januslens logs [count]`          | Print recent server logs, defaulting to 20.       |
| `januslens logs all`              | Print all retained entries.                       |
| `januslens monitor`               | Follow new server log entries.                    |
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
commands write to standard output and exit with code 0. Operational failures exit with code 1.
Invalid usage exits with code 2. Diagnostics go to standard error.

### Track repositories

Run `januslens track` anywhere inside a working tree or pass a relative or absolute path to a
directory or file. Quote paths containing spaces.

```sh
januslens track
januslens track "../Example Project/src/index.ts"
januslens list
januslens untrack "../Example Project"
```

JanusLens saves each working-tree root once. `list` shows names and absolute paths, including
unavailable repositories. If a repository moves or disappears, pass its saved root to `untrack`.
Without a path, `untrack` uses the current repository.

Manage tracking on the host with the CLI or the [configuration file](#configuration). These commands
work with the server stopped. Connected browsers pick up changes automatically. Selecting a
repository in the browser never changes which repositories the server shares.

### Manage running servers

Run `januslens start` from any directory. It waits for the listener, prints the address and process
ID (PID), then releases your terminal. Closing the terminal leaves the server running.

Change the saved port and run `januslens start` again to launch another instance. Existing servers
keep their original settings. On an occupied port, JanusLens reports the existing instance or a port
conflict. It never selects another port automatically.

Use `januslens start --insecure` for one unencrypted session on a trusted network. An existing
listener keeps its protocol. HTTPS startup errors never trigger a fallback to HTTP.

**`januslens stop` and `januslens restart` affect every matching process on the machine.** An
unrelated process with the same name could also be stopped. Check `januslens status` first if you
share the machine. It lists visible servers across ports, including foreground servers. Uptime
appears as elapsed time, for example `42s`, `5m 12s` or `2d 3h 4m 5s`.

`januslens status` reports which servers need a restart to apply a saved host, port or protocol. It
identifies temporary HTTP overrides and warns if it cannot check the saved settings. For example,
after changing the port from 9448 to 9000, the server stays on 9448 until you restart it. Restoring
9448 clears the notice. Tracking changes take effect immediately.

- `stop` sends SIGTERM and waits for exit. Running it again is harmless.
- `restart` waits for all matches to exit, then starts **one** server with the current settings. A
  shutdown failure prevents startup.

OS permissions can limit discovery and termination. Linux and macOS servers drain active HTTP
requests on shutdown. Windows may terminate a server immediately.

### Read server logs

Each server keeps a short history of startup, configuration changes, repository availability and
operational failures in memory only. It records the first error immediately and summarizes identical
repeats after 30 seconds. Stopping or restarting the server discards that history. JanusLens never
writes log files automatically.

Run `januslens logs` on the host for the latest 20 entries, oldest first. Specify a positive count
or `all` to read up to the retained limit of 1,000 entries or 1 MiB. Use `--port` to select a
different port for this command only. The CLI detects HTTP or HTTPS on the selected listener and
verifies HTTPS with your local JanusLens CA.

```sh
januslens logs
januslens logs 5
januslens logs all --port 9000
januslens logs all > debug.log
```

Only log entries go to standard output. Errors go to standard error. The last example saves a
snapshot to a file you manage.

Run `januslens monitor` to follow new entries as they arrive. The terminal stays quiet until the
server records another event. Use `januslens logs` for earlier entries.

```sh
januslens monitor
januslens monitor --port 9000
januslens monitor >> debug.log
januslens monitor | tee -a debug.log
```

Multiple monitors can follow the same server. Press **Ctrl+C** to stop just your monitor. If the
server stops or the connection drops, the command reports the disconnect on standard error and exits
with code 1. Run it again to reconnect.

Anyone who can reach the workspace can read its server diagnostics. Open `/api/logs` for the latest
20 entries, `/api/logs?count=5` for the latest five or `/api/logs?count=all` for the full retained
history. The response is a JSON array ordered oldest to newest. Reading it leaves the history
intact.

## Configuration

`januslens config` prints the saved JSON exactly as written. `januslens config --path` prints only
the absolute file path. Both work even if the JSON needs repair.

Only the host operator can change server settings and repository tracking. Anyone who can reach the
workspace can inspect saved settings and listener status.

Open **Settings → Server information** to see the JanusLens version, connection status, uptime and
number of tracked repositories. **Active** shows the protocol, address and port in use. **Saved**
shows what a normal start would use. The dialog also identifies a temporary `--insecure` override.
Uptime updates every second while connected and resyncs when the browser reconnects.

An amber warning on the button means **Restart required**. Open the dialog to see which saved values
differ. Restart JanusLens on the host to apply them. Tracking changes take effect live. The dialog
refreshes when opened, when the configuration changes and when the browser reconnects. If the saved
settings are unavailable, check the configuration on the host.

- `GET /api/config` returns the saved `host`, `port`, `secure` and `tracked` settings with defaults
  applied, duplicate paths removed and unknown properties omitted.
- `GET /api/status` shows the active listener, any temporary HTTP override and the names of settings
  that require a restart. If the configuration cannot be read or validated, the server still reports
  its status and returns `null` for `pendingRestart`.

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

Update one or more settings together, or edit the JSON file directly.

```sh
januslens config --host 127.0.0.1 --port 9448 --secure true
```

Changes to tracked repositories take effect immediately. Restart the server to apply a new host,
port or protocol. Use `januslens config --secure false` to default to HTTP and
`januslens config --secure true` to restore HTTPS.

### Configuration rules

The file must contain a JSON object. Missing settings use the defaults above. An explicit `null` is
invalid for any known setting.

- `host` accepts an IPv4 address, an IPv6 address without brackets or a hostname such as
  `localhost`. Keep the port separate.
- `port` must be a JSON integer from 1 through 65535.
- `secure` must be the JSON boolean `true` or `false`, without quotes.
- `tracked` must be an array of absolute paths for the machine running JanusLens. Repeated identical
  paths count once, in order of first appearance.

Reading the file leaves it unchanged. The CLI validates updates, preserves unknown properties and
saves changes atomically. Simultaneous edits can still overwrite one another.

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

New certificates include the machine's hostname so you can tell servers apart. For example,
`workstation` issues **JanusLens Local CA (workstation)** and **JanusLens (workstation)**. Existing
certificates keep their original names. Changing a CA's name requires
[replacing the CA](#certificate-coverage-and-renewal) and installing it again on each device.

**Keep both private keys on the server.** Never copy them to reviewing devices or commit them to
Git. JanusLens excludes its certificate directory from repository views even when a parent directory
is tracked. Other ignored files can still expose secrets.

Use `januslens trust --port 9450` if the default setup port is busy. The temporary server uses the
configured host and serves only the setup page and public CA. A loopback-only host limits setup to
that machine. Restart the trust command if you replace the CA during setup.

For manual transfer, use `januslens config --path` to locate the configuration directory and copy
only `certificates/ca.crt`. To display the fingerprint, run this from the server's `certificates`
directory.

```sh
node -p "new (require('node:crypto').X509Certificate)(require('node:fs').readFileSync('ca.crt')).fingerprint256"
```

#### Certificate coverage and renewal

The certificate covers the server's hostname, configured hostname, `localhost`, loopback and local
interface addresses present at issuance. Use a name your device can resolve. The listening address
`0.0.0.0` means all IPv4 interfaces and is excluded from the certificate.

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

## Network access and limitations

Connect directly on the listening port using an IP address, `localhost`, the machine's hostname, its
`.local` name or the configured listener hostname. Browser WebSockets require a matching origin.
Other LAN aliases and reverse proxies are outside this direct-access setup.

JanusLens does not configure port forwarding, UPnP or public tunnels. Restrict network access to
people you trust with every file in the tracked repositories. You are responsible for securing any
external access.

- The viewer accepts UTF-8 text and PNG, JPEG, GIF, WebP and SVG images up to **1 MiB** per version.
  It skips symbolic links and Git metadata. Text over 50,000 lines can be copied in full without
  displaying every line.
- Large working trees can take longer to watch and inspect. Git inspection commands have a 15-second
  timeout and a 16 MiB output limit.
- Checkpoints follow paths, so renames and branch switches can affect which baseline you see. There
  is no checkpoint history or offline repository cache.

## Read-only repository endpoints

With the default HTTPS settings, open [the repository list](https://127.0.0.1:9448/api/repositories)
on the server machine. `GET /api/repositories` returns the ID, name, absolute path and availability
of each tracked root.

Use the ID in `GET /api/repositories/:id/status` to retrieve branch, HEAD and changed files. The
same prefix supports `tree`, `file`, `image`, `diff` and `versions`. Supply URL-encoded,
repository-relative paths. Only the browser compares saved checkpoints.

`GET /api/repositories/:id/history` lists commits reachable from the current `HEAD`. It returns 50
commits by default. Use `?limit=10` for a smaller page and pass the URL-encoded `nextCursor` as
`cursor` for the next page. A null cursor means you've reached the end. If `HEAD` changes between
pages, start again without a cursor.

Use a commit's full `hash` from that list in `GET /api/repositories/:id/history/:hash/files` to see
the files it changed. The response identifies the comparison parent and includes both paths for
renames. Addition and deletion counts are null for binary files, symlinks and submodules. Merges
show what changed on the receiving branch compared with its previous tip. A first commit shows all
files as additions. If the parent is missing from the local history, the API returns an error
explaining why the comparison is unavailable. Add `?base=<full-commit-hash>` to compare directly
from a chosen commit to `:hash`. The response then identifies the starting commit as `base` instead
of `parent`.

To retrieve the two versions of a changed file, use
`GET /api/repositories/:id/history/latest/diff?path=README.md`. Replace `latest` with a full commit
hash to inspect an earlier commit. By default the comparison starts at the first parent. Add
`&base=<full-commit-hash>` to choose a different starting point. Use the new path for renames and
the previous path for deletions.

See the
[repository API documentation](https://github.com/PacificWharf/JanusLens/blob/main/DEVELOPMENT.md#repository-inspection)
for parameters, response fields and limits.

## Development

From a source checkout with Node.js 26 LTS, install the development dependencies and build the CLI.

```sh
npm ci
npm run build
node dist/cli.js help
```

Use `node src/cli.ts help` to run the TypeScript entry point directly. `npm run dev` starts the
server in the foreground with the same per-user settings as the installed CLI. Press Ctrl+C to stop
that foreground server.

See the
[technical specification](https://github.com/PacificWharf/JanusLens/blob/main/DEVELOPMENT.md) for
architecture, development conventions and testing instructions.

## Future work

The [roadmap](https://github.com/PacificWharf/JanusLens/blob/main/ROADMAP.md) includes review
annotations and bulk review.

Other possibilities include search, checkpoint history, a commit graph and feedback export for
coding agents.

## FAQ

### Does JanusLens support light mode?

No.

### Will light mode be added in a future release?

No.

### Can I submit a pull request implementing light mode?

Developers who work in light mode are monsters, and this project does not support that kind of
savagery.

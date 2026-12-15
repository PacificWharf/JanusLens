<img src="docs/januslens.svg" width="80" height="80" alt="JanusLens logo">

# JanusLens

**Observe. Compare. Review.**

A live, local-first code review workspace for iterative development.

A [Pacific Wharf project](https://github.com/PacificWharf/JanusLens) · [MIT license](LICENSE) ·
[Technical specification](DEVELOPMENT.md) · [Roadmap](ROADMAP.md)

> **Development status** — The CLI starts the server in the background, manages host and port
> settings, displays help and reports its version. The server provides a status page and logo. Stop,
> restart, status, repository monitoring, diagnostics and the review workspace are planned.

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

| Command                          | Available now                                    |
| -------------------------------- | ------------------------------------------------ |
| `januslens` or `januslens help`  | Show the main menu.                              |
| `januslens help <command>`       | Explain any command, including planned ones.     |
| `januslens start`                | Start the server and report its address and PID. |
| `januslens config`               | Print the saved configuration JSON.              |
| `januslens config --path`        | Print only the absolute configuration path.      |
| `januslens config --host <host>` | Save a listening address or hostname.            |
| `januslens config --port <port>` | Save a listening port.                           |
| `januslens version`              | Print the package version.                       |

Use `help` and `version` as commands. The flags `--help` and `--version` are unsupported. Successful
commands write to standard output and exit with code 0. Operational failures and unavailable
commands exit with code 1. Invalid usage exits with code 2. Diagnostics go to standard error.

## What changed since I last looked?

Imagine an AI coding agent editing a repository on your workstation while you review from your
phone. You read a 200-line change, then the agent edits three more lines in the same file. A diff
against the last commit shows the whole session again. JanusLens will let you see just those three
edits.

Mark the version on your screen as reviewed to save a **checkpoint** in that browser. If a new edit
arrives while you read, the diff stays in place. Refresh when you're ready and compare against the
version you actually saw. No intermediate commit or special integration is required. The same
workflow applies to edits made by a person, an editor or any coding agent.

### Planned review tools

- Switch between live repositories, browse files and history, and inspect staged, unstaged and
  untracked changes. Compare selected commits or inspect the latest commit.
- Read unified diffs on a phone or switch to side-by-side views on a larger display. Expand context,
  adjust type size and wrapping, and move between changed files without losing your place.
- Filter reviewed files, leave personal notes and see which files changed again. Clear a checkpoint
  to return to Git `HEAD`. A commit that records the exact reviewed content clears the redundant
  checkpoint automatically. Unrelated commits and different content leave it intact.
- Switch between a Markdown diff, raw source and a sanitized preview. External resources stay
  blocked by default. The entire interface uses dark mode.

## Run the server

> **Trusted networks only.** The default `0.0.0.0:9448` listens on every IPv4 interface without
> authentication. The development server exposes only a status page and the JanusLens logo. For
> access from this machine only, run `node src/cli.ts config --host 127.0.0.1` before starting.

With the CLI linked, run `januslens start` from any directory. From a checkout with dependencies
installed, use `node src/cli.ts start` or, after building, `node dist/cli.js start`.

The command waits for the listener, prints its address and process ID (PID), then returns control to
the terminal. The detached process runs independently of the terminal or SSH connection. An occupied
port produces an error without switching ports. Repeating `start` reports the existing instance,
even after a settings change. New host and port settings apply on the next launch.

With the defaults, open [http://127.0.0.1:9448/](http://127.0.0.1:9448/) on the same machine. The
dark page shows the version and confirms that the server answered the request.

### Stop a background server manually

Until `januslens stop` is available, use the PID printed at startup. The record in
`runtime/instance.json` beside `config.json` can outlive the server. **Verify the process before
terminating it.** Check for Node running the JanusLens `dist/server.js` or `src/server.ts` entry
point and confirm it owns the expected listener. Substitute the numeric PID below.

- Linux or macOS — inspect `ps -p <PID> -o pid=,args=`, then use `kill -TERM <PID>`.
- Windows — inspect the command line in Task Manager's Details tab, then use
  `Stop-Process -Id <PID>` in PowerShell.

### Foreground development

For an interactive server, run the following from the checkout.

```sh
npm run dev
```

Press Ctrl+C to stop the foreground process. Both launch modes recognize the same running instance.

### Network access for the planned review workspace

The initial release will have no login, account system or role separation. **Anyone who can reach
the server will be able to read exposed repositories and change the configuration**, including
adding other Git repositories accessible to the server process.

Choose a listening address and network access rules appropriate for the machine. For mobile review,
use the server's reachable LAN address and port on a network you trust. JanusLens will never set up
port forwarding, UPnP or public tunnels. You are responsible for securing any external access.

The initial release will only observe repositories. Tracking changes the application's
configuration. Untracking leaves the repository and its files untouched.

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

| Command                    | Intended behavior                                                         |
| -------------------------- | ------------------------------------------------------------------------- |
| `januslens stop`           | Shut down gracefully.                                                     |
| `januslens restart`        | Stop the server and start it again.                                       |
| `januslens status`         | Report the server's current state.                                        |
| `januslens track [path]`   | Track the repository containing the current directory or given path.      |
| `januslens untrack [path]` | Remove that repository from the tracked list without touching its files.  |
| `januslens list`           | List tracked repositories.                                                |
| `januslens logs [count]`   | Show the most recent 20 entries by default, or up to the requested count. |
| `januslens logs all`       | Show all retained entries.                                                |
| `januslens monitor`        | Follow new log messages over WebSockets.                                  |

Repeated stops will be harmless. Stale runtime data or a reused process ID must never cause an
unrelated process to be stopped.

Tracking and untracking will work with the server stopped. Paths can be relative or absolute and
name a file or directory. Each Git working-tree root appears once. Invalid paths and paths outside
Git working trees produce an explanatory error.

### Planned diagnostics

The server will keep a circular buffer in memory, limited to 1,000 entries or 1 MiB, whichever comes
first. It will discard the oldest entries first and lose all log history on shutdown. There will be
no automatic log files, rotation or logging settings.

Expect `INFO`, `WARN` and `ERROR` messages, with repeated errors deduplicated and rate-limited.
Routine filesystem events, Git refreshes, HTTP requests, WebSocket messages, source code, file
contents and review checkpoints stay out of the log.

Multiple clients will be able to monitor simultaneously. Ctrl+C will disconnect just that monitor.
To keep a copy yourself, redirect or pipe the output in a compatible shell.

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

Set the host and port separately or save both in one atomic update.

```sh
januslens config --host 127.0.0.1
januslens config --port 9448
januslens config --host 127.0.0.1 --port 9448
```

These commands save settings without starting a server. Use `--path` by itself. If either setting is
invalid, neither change is saved. If the existing file is invalid, use `januslens config --path` to
locate it and repair it in your editor.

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
    "tracked": []
}
```

### Configuration rules

The file must contain a JSON object. Missing settings use the defaults above. An explicit `null` is
invalid for any of the three settings.

- `host` accepts an IPv4 address, an IPv6 address without brackets or a hostname such as
  `localhost`. Keep the port separate.
- `port` must be a JSON integer from 1 through 65535.
- `tracked` must be an array of absolute paths for the machine running JanusLens. Repeated identical
  paths count once, in order of first appearance.

The reader keeps extra properties separate and leaves the file unchanged, even on errors. It checks
syntax without looking up the host, opening a port or accessing the listed paths.

The configuration service validates changes and skips saves when the effective settings are
unchanged. A save preserves extra properties and replaces the file in one step. Simultaneous edits
can still overwrite one another.

### Planned settings and browser storage

`tracked` will hold absolute Git working-tree roots. Display names will normally come from directory
names. You'll be able to manage the list with the CLI and edit settings in the browser or JSON file.
Tracking changes will take effect live. Host or port changes may require a restart.

Each reviewing browser keeps checkpoints, including reviewed file content, and annotations in
IndexedDB. Preferences live in localStorage. These stay on that device across normal restarts.
Clearing site data can erase them. There is no server-side review account or synchronization.

## Possible future work

Ideas beyond the initial release include line-level notes, consolidated feedback export for coding
agents, checkpoint history, a commit graph, file and repository-wide code search, a recent activity
timeline, Progressive Web App support, richer rendered Markdown comparisons and optional Git
management or repository editing tools. None are release commitments.

## FAQ

### Does JanusLens support light mode?

No.

### Will light mode be added in a future release?

No.

### Can I submit a pull request implementing light mode?

Developers who work in light mode are monsters, and this project does not support that kind of
savagery.

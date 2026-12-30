# JanusLens technical specification

This is the authoritative implementation reference for the initial release of
[JanusLens](https://github.com/PacificWharf/JanusLens), a Pacific Wharf project licensed under the
[MIT license](LICENSE). The [README](README.md) describes current availability and intended usage.
The [roadmap](ROADMAP.md) defines delivery order and completion criteria.

Requirements below describe the target release. The [open decisions](#open-decisions) identify
choices still requiring resolution. Examples illustrate behavior without fixing an API or storage
schema. Record approved changes here and update the roadmap and public guidance when affected.

## Product and design principles

**Observe. Compare. Review.** JanusLens is a live, local-first code review workspace for iterative
development. A reviewer on a phone should be able to follow edits on another machine and answer
“What changed since I reviewed this file?” even when the author has made no intermediate commits.

1. Observe without interfering with the working tree, index, history or author's workflow.
2. Stay independent of coding agents and editors. Neither side needs to identify or integrate with
   the other.
3. Design for mobile review first. Make larger screens useful without making them necessary.
4. Use review checkpoints to separate successive edits within a single Git change.
5. Keep personal review data and preferences on the reviewing device.
6. Keep the design simple for individual developers and small groups on trusted local networks.
   Prevent data corruption and unintended repository changes. Handle realistic failures and weigh
   the likely impact on users before adding complexity for rare cases.
7. The host operator controls listener settings and which repositories are shared. Reviewing devices
   control presentation and personal review state.
8. Preserve room for future changes without building speculative features or placeholders.
9. Make the right thing easier to do than the wrong thing. Keep unseen changes visible and require
   an intentional action to replace the review baseline.
10. Use dark mode exclusively. Omit light themes, theme selectors and system theme detection.

## Architecture and data ownership

The server runs on the machine with the Git working trees. It serves compiled browser assets and an
HTTP API through Express. A mobile or desktop browser renders the views and owns the review
workflow. Both the globally installed and temporary CLI must support Linux, Windows and macOS.

| Component                                  | Responsibility                                                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Node.js LTS, TypeScript ES modules         | Run the CLI and server. Resolve application assets independently of the caller's working directory.                     |
| Native Git CLI via Node.js child processes | Inspect working trees, the index, commits and file content using structured arguments.                                  |
| Chokidar                                   | Detect relevant filesystem and Git metadata changes and observe configuration edits.                                    |
| Express over HTTP or HTTPS                 | Serve compiled assets, retrieve files, answer Git queries and report server settings read-only.                         |
| Node.js crypto and `node-forge`            | Generate and verify the local CA and server certificates in memory.                                                     |
| Node.js `ws` and native browser WebSockets | Carry repository subscriptions, notifications and connection health signals. Support CLI log streaming over WebSockets. |
| Vanilla TypeScript and plain CSS           | Implement the mobile-first interface, navigation and review controls.                                                   |
| Highlight.js, Marked and DOMPurify         | Highlight source, parse Markdown and sanitize rendered HTML before display.                                             |
| jsdiff (`diff`)                            | Compare two texts in the browser, align lines and locate changed words.                                                 |
| npm, Jest, ESLint and Prettier             | Manage dependencies and distribution, test behavior, enforce coding standards and format sources and documentation.     |

Keep ordinary queries on HTTP. A live notification tells the browser that an earlier result may be
stale. It must never cause an automatic review action. Use local assets and avoid CDNs, telemetry
and unnecessary external requests. Do not introduce React, Vue, Angular, Socket.IO, Docker, a
database server or an authentication framework.

| Data                                       | Owner and persistence                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Source, index and commits                  | Git and the working tree remain authoritative. The initial release observes them without intentionally modifying them.   |
| Listener settings and tracked roots        | One JSON file per operating-system user running JanusLens, shared by that user's CLI and server.                         |
| Reviewed versions and personal annotations | IndexedDB in the reviewing browser, isolated by repository and file. No server-side account, storage or synchronization. |
| Presentation preferences                   | Browser localStorage, independent of server configuration.                                                               |
| Server log history                         | Bounded circular buffer in server memory for the lifetime of one process.                                                |

The CLI supports repository tracking, command discovery, argument validation, version reporting,
configuration display and listener settings updates. The configuration service initializes, reads,
validates and atomically replaces settings. Express serves the repository, source, diff and Markdown
viewer and its API in the foreground or through detached `start`. The CLI can inspect, stop and
restart servers. The server watches repositories and settings and notifies subscribed browsers. The
browser can inspect settings. Each server records operational events in memory and serves retained
entries over HTTP or HTTPS. The CLI can print a snapshot or follow new entries over WebSockets.

## Installation and command line

Distribute the `januslens` npm package with the `januslens` executable. Support permanent
installation with `npm install -g januslens` and temporary execution with `npx januslens`. Both must
resolve the same per-user settings. The compiled program and its assets must work outside a source
checkout.

### Command contract

| Invocation                        | Behavior                                                                   | Availability |
| --------------------------------- | -------------------------------------------------------------------------- | ------------ |
| `januslens`                       | Display the main help menu.                                                | Implemented  |
| `januslens start`                 | Start a detached server using persisted settings.                          | Implemented  |
| `januslens start --insecure`      | Force HTTP for this launch only.                                           | Implemented  |
| `januslens stop`                  | Signal every matching server and wait for exit.                            | Implemented  |
| `januslens restart`               | Stop all matching servers, then start one with current settings.           | Implemented  |
| `januslens restart --insecure`    | Stop all matching servers, then start one using HTTP for this launch only. | Implemented  |
| `januslens status`                | Report all discovered servers, their listener protocols and status.        | Implemented  |
| `januslens track [path]`          | Add the containing Git working tree.                                       | Implemented  |
| `januslens untrack [path]`        | Remove the containing working tree from configuration.                     | Implemented  |
| `januslens list`                  | List configured repositories.                                              | Implemented  |
| `januslens logs [count]`          | Show recent retained messages, defaulting to 20.                           | Implemented  |
| `januslens logs all`              | Print the full retained buffer.                                            | Implemented  |
| `januslens monitor`               | Stream new log entries over WebSockets.                                    | Implemented  |
| `januslens config`                | Print the saved configuration text verbatim.                               | Implemented  |
| `januslens config --path`         | Print only the absolute configuration file path and a newline.             | Implemented  |
| `januslens config --host <host>`  | Save the listener IP address or hostname.                                  | Implemented  |
| `januslens config --port <port>`  | Save the listener port.                                                    | Implemented  |
| `januslens config --secure true`  | Save the HTTPS preference. Also accept `false`.                            | Implemented  |
| `januslens config --recert`       | Issue a new server certificate and key using the existing CA.              | Implemented  |
| `januslens config --recert-ca`    | Regenerate the CA and server pairs after confirming replacement.           | Implemented  |
| `januslens trust [--port <port>]` | Serve the public CA and setup page in the foreground.                      | Implemented  |
| `januslens version`               | Print the installed package version.                                       | Implemented  |
| `januslens help [command]`        | Display the main menu or describe one command and its options.             | Implemented  |

The [entry point](src/cli.ts) passes arguments to the [dispatcher](src/cli/dispatch.ts) and writes
the result to the appropriate stream. The [command definitions](src/cli/commands.ts) supply command
names, arguments, descriptions and available handlers to dispatch and [help](src/cli/help.ts). Keep
each operation independently testable. Help looks up a command without executing it. Version comes
from the package's own `package.json`, independent of the caller's working directory.

Bare invocation and `help` must produce identical output. Group commands under Server management,
Repository management, Diagnostics and Application management. Use exact command names. Reject
`--help` and `--version`, unknown names or topics, surplus arguments and invalid operands. Validate
syntax even when the operation is unavailable. For `logs`, accept a positive decimal integer or the
literal `all`. For paths, reject blank arguments and use an explicit relative path such as
`./-project` for a name starting with a dash. Report path and Git discovery failures as operational
errors.

| Exit code | Meaning                                          | Output                                  |
| --------: | ------------------------------------------------ | --------------------------------------- |
|         0 | Success                                          | Requested information on stdout         |
|         1 | Operation failed or recognized but unimplemented | Diagnostic on stderr                    |
|         2 | Invalid command, help topic or arguments         | Diagnostic and usage guidance on stderr |

### Configuration command

The [configuration command](src/cli/config.ts) displays the saved UTF-8 text through
`readConfigText`. Preserve whitespace, missing defaults, unknown properties and the presence or
absence of a final newline. `--path` is exclusive and requires no content read. Both display forms
bypass JSON validation so a user can inspect and repair a broken file.

Accept `--host <host>`, `--port <port>` and `--secure <true|false>` once each in any combination or
order. Require decimal digits for the port and lowercase `true` or `false` for the HTTPS preference.
Validate all arguments before submitting a single partial update to `writeConfig`. Report whether
the file changed. Reject unknown options, missing or invalid values, repeated options and mixed
display and update requests with exit code 2. Report failures reading, validating or replacing the
stored file with exit code 1. Repository tracking remains separate from listener settings.

Treat [certificate regeneration](#certificate-regeneration) options as standalone operations. Reject
combinations with settings, display options, other commands or extra arguments before prompting or
touching certificates.

### Repository management (implemented)

[Repository commands](src/cli/repositories.ts) operate on per-user settings independently of the
server. Omitted paths use the current directory. Resolve relative paths from that directory.

- [Discovery](src/repository.ts) passes the directory or a file's parent to native
  `git --no-optional-locks -C <directory> rev-parse --show-toplevel` with separate arguments. Use
  the absolute physical working-tree root. Preserve spaces, including those at the end of directory
  names. Report missing Git, invalid paths and paths outside a working tree.
- `track` appends the root unless an equivalent path is already present. Keep distinct roots with
  the same directory name. `untrack` checks for the saved root path before discovery so users can
  remove unavailable repositories. Otherwise resolve the containing root as for `track`.
- Read the latest configuration before applying a change. Pass only the updated `tracked` array to
  `writeConfig`. An already tracked root or an already untracked working tree is a successful no-op.
  Leave repository files and Git state untouched.
- `list` reports the directory name and absolute path of every saved entry in order. Mark redirected
  roots and entries with no visible `.git` file or directory as unavailable. This check does not
  verify repository integrity. An empty list produces an explicit message. Listing never runs Git.

## Foreground development server (implemented)

Run `npm run dev` or `node --title=januslens dist/server.js` after building. Both launch modes use
[the server module](src/server.ts). Importing it has no startup side effects. The programmatic
`startServer(file?, options?)` initializes missing settings, validates the configuration and
resolves with the server after the `listening` event. Its caller owns shutdown via `server.close()`.

Use the validated `secure` setting unless `options.secure` explicitly overrides it for this
invocation. HTTPS calls [certificate initialization](#certificate-storage-and-initialization) before
binding. Pass the returned server key and certificate to Node's native HTTPS server. Fail startup on
certificate, TLS or bind errors without falling back to HTTP or another port. HTTP startup skips
certificate initialization. Both transports share the same Express routes, monitor and shutdown
path.

The default is HTTPS on `0.0.0.0:9448`. Report the active protocol, bound address and PID. Both
entry points report configuration, asset, certificate and binding failures on stderr with exit
code 1.

- `GET /` serves the [repository viewer](#repository-status-viewer-implemented) with the package
  version. Serve only the named assets `/januslens.svg`, `/viewer.css`, `/viewer.js`, `/source.js`,
  `/diff.js`, `/review.js`, `/live.js`, `/uptime.js` and `/markdown.js`. Serve `/highlight.js`,
  `/jsdiff.js`, `/marked.js` and `/purify.js` from the installed `@highlightjs/cdn-assets`, `diff`,
  `marked` and `dompurify` packages. HTTPS also serves the
  [installation assets](#pwa-installation-implemented). No CDN or browser bundler is required.
- TypeScript compiles the viewer modules from `src/` to `dist/`. Use type-only imports for server
  types. For direct source launches, Node strips types before serving the modules. Restart after
  changing assets.
- `GET /api/status` returns the application name, version, PID, process uptime in whole seconds and
  [listener and restart information](#discovery-and-status-implemented). Keep saved values and
  repository data out of this response. Process termination remains local to the host.
- `GET /api/logs` returns a [snapshot of retained diagnostics](#log-retrieval-implemented) from this
  listener.
- The repository endpoints expose tracked paths, Git status, directory listings and
  [file contents](#file-retrieval-implemented), including changed or deleted files from the index
  and `HEAD`, to anyone who can reach this listener.

## Local certificate generation (implemented in memory)

[Certificate generation](src/certificates.ts) returns PEM certificate and key pairs. Node generates
independent RSA-2048 keys and random serials with 128 bits of entropy. Forge builds and signs X.509
certificates using SHA-256. Before returning a pair, Node checks the key match, certificate role,
validity, issuer and signature.

- `generateAuthority()` creates a self-signed **JanusLens Local CA** valid for ten years. Its
  critical basic constraints allow no intermediate CAs.
- `generateServerCertificate(authority, host)` issues a fresh key and server certificate for 365
  days or the remaining CA lifetime, whichever is shorter. The extended key usage allows server
  authentication only. The issuer must be a valid self-signed CA with its matching key.
- Include `localhost`, loopback addresses, the machine hostname, its `.local` form for single-label
  names, the configured host and current physical and virtual interface addresses. Encode DNS names
  and IP addresses separately, deduplicate them and exclude `0.0.0.0` and `::`. The certificate
  identifies the server, so reviewing devices need no entries.

New common names are `JanusLens Local CA (<hostname>)` and `JanusLens (<hostname>)`. Use
`os.hostname()` at issuance, preserving case and shortening the label as needed to keep the common
name within 64 characters. This does not change subject alternative names. Reuse valid certificates
regardless of their labels, including CAs issued before hostname labeling.

Generation runs without external tools, filesystem writes or changes to device trust.

## Certificate storage and initialization

After initializing configuration, the global npm install hook calls
[`initializeCertificates(file)`](src/certificate-store.ts). Local installs skip initialization.
Installation failures produce a warning without printing certificate contents. HTTPS startup and the
trust command reuse this operation. Starting the HTTP workspace requires no certificates.

- Keep `ca.crt`, `ca.key`, `server.crt` and `server.key` in `certificates/` beside the
  configuration. Restrict the directory to `0700` and keys to `0600` on POSIX. On Windows, use the
  current user's SID and a protected directory ACL inherited by new files. Protect existing keys
  explicitly. Reject redirected directories, non-regular files and multiply linked material.
- During automatic initialization, create a CA only if all four files are absent. Verify both
  existing pairs and return only the server pair. Keep valid certificates even if hostnames or
  network addresses change. Never automatically replace an incomplete or invalid CA. If either
  server file is missing, generate a fresh pair under the verified CA. Report a damaged or expired
  complete pair for explicit recovery.
- Stage validated pairs and temporary copies of files being replaced in a private directory. Publish
  missing files with exclusive hard links and replace existing files by rename. Restore replaced
  files and remove new ones on failure. If rollback itself fails, retain the recovery directory and
  report its location. A concurrent initializer can reuse a complete winner. This requires hard-link
  support and does not make the four files a single crash-atomic update.
- Exclude the physical certificate directory from HTTP inspection, directory listings, Git
  decorations and live notifications. Reject complete unencrypted PKCS#8 PEM blocks in working files
  and Git blobs so a hard link or staged copy cannot reveal private keys. This limited check does
  not provide general secret detection.

### Certificate regeneration

Both commands reuse `initializeCertificates` and the current configured host. Neither changes the
saved settings, trust stores or running servers. An empty store uses ordinary first initialization.

- `--recert` requires a valid existing CA whenever material exists. Replace just the server pair,
  even if it is expired, damaged or incomplete. Refresh local DNS and IP names during issuance.
- `--recert-ca` can recover from a broken CA. Before changing any existing material or permissions,
  require terminal input and a visible prompt on stderr. Accept only `y` or `yes`, ignoring case and
  surrounding whitespace. Reject piped confirmation, EOF, interruption and all other responses with
  exit code 1. Leave the store untouched on cancellation.
- Report when a restart is needed to load new material. After CA replacement, tell the operator to
  install the new public CA certificate on each reviewing device.

### Device trust server (implemented)

[`januslens trust`](src/cli/trust.ts) runs a temporary foreground [HTTP listener](src/trust.ts) on
the configured host and port 9449, independent of the workspace port and protocol. Accept one
optional `--port` with a decimal value from 1 to 65535. Leave settings untouched. Report certificate
and bind failures before announcing readiness. SIGINT and SIGTERM close this listener and its
connections. No workspace process is required or signaled.

Initialize certificates once. Parse `ca.crt` as X.509 and serialize only the public certificate for
download. Pin the response and its SHA-256 fingerprint to that snapshot until exit. Apply the direct
host and origin checks. Allow GET and HEAD only at `/` and `/ca.crt` with caching disabled. Keep all
repository, configuration and private key routes inaccessible.

Show the current machine hostname in the terminal and on the setup page. Suggest
`januslens-<hostname>-ca.crt` for the download while keeping `ca.crt` on disk. Use only ASCII
letters, digits, dots and hyphens in the hostname label. Never derive it from request headers. Print
the fingerprint in the terminal so the operator can independently compare it with the downloaded
certificate before manual installation. Never modify trust stores.

### PWA installation (implemented)

On trusted HTTPS, use the browser's install action for the
[workspace](README.md#install-the-web-app). The [manifest](public/manifest.webmanifest) uses `/` for
identity, scope and launch, standalone display and both orientations. Serve 192 and 512 px PNGs
rendered from the existing SVG on `#101216`. The 512 px maskable version renders the SVG at 448 px
centered on the same background. Keep the SVG favicon. Respect safe areas in the workspace and
drawers. HTTP omits the manifest and installation routes and skips worker registration, including on
loopback.

- At HTTPS startup, use the same hostname label as the certificates and trust page. Set the manifest
  name to `<hostname> — JanusLens` and use just the hostname for `short_name` and
  `apple-mobile-web-app-title`. Keep these labels independent of the request address, selected
  repository and browser tab title. Preserve the manifest URL and app identity across name changes.
- Send `Cache-Control: no-store` on workspace responses. The [service worker](public/sw.js) stores
  only `/offline.html` in Cache Storage during installation. Embed the logo, styles and reconnect
  script in that page. Include its digest in the worker script so a changed page triggers an update.
- Intercept only same-origin GET navigations to `/`. Fetch the workspace from the network first. On
  network failure or an eight-second timeout, return the offline screen. Leave HTTP errors, assets,
  Git queries, files, API responses and WebSockets to the normal network path.
- The [offline screen](public/offline.html) shows the current origin. Check `/api/status` on
  **Reconnect**, when the browser comes online and every ten seconds while the page is active. Avoid
  overlapping attempts. On a JanusLens response, replace the page with `/`. A disconnect inside the
  workspace continues to use the existing live recovery behavior.
- Installation never resets or migrates IndexedDB or localStorage. Storage depends on protocol,
  hostname, port and browser profile. Platforms may isolate installed apps from browser tabs.
  Offline availability requires a successful worker installation and retained browser storage.

**Physical Android verification passed.** The maintainer installed JanusLens, confirmed standalone
display over trusted HTTPS and verified the offline home screen, manual and automatic reconnection
and recovery after restarting the server.

## Background server lifecycle

### Startup (implemented)

[`januslens start`](src/cli/start.ts) uses Node's detached `fork` with ignored terminal streams and
a temporary IPC channel for one startup report. It resolves the server relative to the CLI module,
runs it from the configuration directory and waits for listener readiness. The CLI disconnects IPC
and unreferences the child. Host policies that terminate all processes at logout can still end
background work. After 15 seconds without confirmation, the CLI terminates only its unconfirmed
child and reports failure.

Accept at most one `--insecure` flag on `start` or `restart`. Reject other arguments before starting
or stopping processes. Pass the validated flag to the detached child, which applies `secure: false`
for that launch only. Leave the saved configuration untouched. A duplicate start reports the
existing listener without changing its protocol.

Each launch reads current settings and tries the requested address and port. Other ports can run
independently. Only on `EADDRINUSE` does startup [query the conflicting listener](src/status.ts). A
JanusLens response produces an already-running message and exit code 0. Otherwise report the
conflict without falling back to another port. Probe wildcard binds through the corresponding
loopback address. Include the listener's actual protocol in startup and duplicate reports.

### Discovery and status (implemented)

Use [OS process and socket tables](src/cli/processes.ts) for all running instances. Keep the
`januslens` process title. The CLI and development script also supply Node's `--title=januslens`
argument so the server command is recognizable where the executable remains `node.exe`. Accept an
optional trailing `--insecure` on the server command line.

- Linux and macOS use `ps` with full command lines, including detached processes, and numeric `lsof`
  TCP listener records filtered by PID.
- Windows uses PowerShell's `Get-CimInstance Win32_Process` for Node command lines and
  `Get-NetTCPConnection` for listening addresses and owning PIDs. Prefer the provided launch
  commands. A relative `node dist/server.js` invocation without the title argument can be
  indistinguishable from an unrelated Node application.

`status` checks each discovered process independently of saved configuration. Query its listeners
for `/api/status` and report the matching PID's protocol, version and uptime. Include processes with
no visible listening port or no valid response. OS permissions can restrict discovery.

The CLI formats elapsed seconds as years (365 days), days, hours, minutes and seconds. Omit leading
zero units and always show seconds, for example `1h 0m 5s`. Keep the API value in seconds.

Each instance reports its own `listener` with the host supplied at startup, port and effective
`secure` flag. Compare the original host string to the saved host so a hostname resolving to an IP
does not itself trigger a restart notice. The CLI continues to display the actual OS socket address.

- `pendingRestart` lists the fields that differ from the latest saved configuration, in the order
  `host`, `port`, `secure`. An empty list means they match. Reverting edits clears the notice.
  Changes to tracked roots never require a restart.
- `insecureOverride` identifies a launch with `--insecure`. If HTTPS is saved, the protocol
  difference remains until a normal restart or a change to the saved preference.
- A missing, unreadable or invalid configuration gives `pendingRestart: null`. Return HTTP 200 so
  discovery and duplicate detection still work. The CLI reports the unavailable comparison and
  accepts older servers that omit restart information.

Status and duplicate checks share [one probe](src/status.ts). Try HTTP first. A native Node HTTPS
listener resets a plaintext connection before sending headers, so retry that case over HTTPS. Share
a one-second deadline across attempts, limit the response to 4,096 characters and never follow
redirects. Derive the protocol from the successful request.

Verify the listener IP and certificate with the current user's public `ca.crt` only. Never
initialize the store, read a private key or change global TLS settings during inspection. Report
certificate verification failures per listener. An unverified listener remains a port conflict.
After CA replacement, OS discovery and shutdown still work for servers using the old certificate.

### Shutdown and restart (implemented)

[`stop`](src/cli/lifecycle.ts) excludes the invoking CLI and sends `SIGTERM` to every match via
`process.kill()`, including foreground servers and unresponsive processes. Matching by title or
server command accepts the possibility of stopping an unrelated same-named process. No HTTP response
is required. Empty results and processes that already exited are harmless.

On Linux and macOS, SIGTERM and SIGINT close the listener, giving active HTTP requests up to three
seconds to finish. Windows can terminate immediately. Poll the selected PIDs with signal 0 for up to
five seconds. Report permission failures and timeouts. `restart` calls `stop` and only after
successful completion calls `start` once with current settings and any one-time HTTP override.

## In-memory diagnostics

### Circular log buffer (implemented)

Each [LogBuffer](src/log-buffer.ts) retains at most **1,000 entries and 1 MiB (1,048,576 bytes)**.
`append` adds an ISO 8601 UTC timestamp with milliseconds, the severity (`INFO`, `WARN` or `ERROR`)
and the message. The byte limit counts the complete UTF-8 entries, including spaces. Entries have no
trailing separator. An oversized entry ends with ` [truncated]` within the limit, preserving
complete UTF-8 characters.

The buffer releases the oldest entries until the new one fits both limits. `recent(count)` returns a
snapshot of the newest requested entries in chronological order. Omitting the count returns all
retained entries. Reading leaves the buffer intact.

### Server events (implemented)

Each call to `startServer` creates a separate buffer. The returned server exposes a read-only
snapshot through `recentLogs(count?)` in the same process. Closing the listener clears its history
and prevents late callbacks from adding entries. Restarting creates a fresh buffer even on the same
port. There are no log files, rotation or logging settings.

- `INFO` records the listening address after startup succeeds, the names of changed settings,
  recovery from invalid configuration and repositories becoming available again.
- `WARN` identifies unavailable repositories, including those missing at startup.
- `ERROR` records configuration read or validation failures, watcher and listener failures and
  unexpected Git or file inspection failures. Startup failures still reach the invoking CLI
  directly.

Use the first ten characters of the repository ID for identification. Keep paths, raw exceptions,
Git stderr, request data, credentials, file contents and review checkpoints out of diagnostics.
Routine filesystem activity, Git refreshes, HTTP requests and WebSocket messages produce no entries.

### Repeated errors (implemented)

Each server records the first `ERROR` immediately. For the next 30 seconds it counts repeats of the
exact same message. Each distinct message has its own fixed deadline. If any repeats occurred, the
buffer appends one `INFO` summary at the deadline with the repeat count and original message, even
if the error has stopped. The next occurrence starts a new window. `INFO` and `WARN` entries,
including recovery notices, remain immediate. Suppression never changes HTTP responses.

Pending counts have a separate limit of 1,000 distinct messages and 1 MiB of UTF-8 message text. If
a new message would exceed either limit, record it directly without starting a timer. Existing
windows continue normally. Timers do not keep the process running. Shutdown cancels them and
discards pending counts along with the history.

### Log retrieval (implemented)

`GET /api/logs` returns the latest 20 entries from this server. The only optional query parameter is
`count`. Accept a positive decimal integer or the literal `all`. Counts above the retained total
return all available entries. Return HTTP 400 with a JSON `error` for unknown parameters, duplicate
counts or invalid values.

Return a JSON array of formatted log strings in chronological order, or `[]` for empty history.
Reading neither consumes entries nor generates new ones. Use the listener's existing Host and Origin
checks and `Cache-Control: no-store`. Read directly from memory so that diagnostics remain available
if the saved configuration becomes unreadable or invalid.

### CLI log retrieval (implemented)

[`januslens logs`](src/cli/logs.ts) reads the configured host and port. Accept one optional
`--port <port>` before or after the count or `all`. Require a decimal port from 1 through 65535. The
override applies to this invocation only. Use loopback for wildcard addresses.

Request `GET /api/logs` using the [same HTTP and verified HTTPS handling as status](src/status.ts).
Detect the active protocol independently of saved settings. Bound the JSON response, validate the
entry count and reject malformed lines or terminal control characters before printing anything.
Print the latest 20 entries by default, up to the requested count or all available entries, oldest
first. Write each line to stdout with a trailing newline. Empty history produces no output. Send
usage errors and operational failures to stderr.

```sh
januslens logs all > debug.log
```

### Live log streaming (implemented)

[`januslens monitor`](src/cli/logs.ts) uses the configured host and port, with the same optional
`--port <port>` override as `logs`. Probe `/api/status` to select WS or verified WSS, then connect
to `/ws` on that listener with the matching HTTP or HTTPS Origin. Verify WSS with the same local CA.

Sending `{"type":"monitor"}` switches this socket to log delivery for the rest of the connection.
The server sends each newly retained entry as `{"type":"log","entry":"…"}` to all monitors,
including suppression summaries. No history is replayed. Workspace subscriptions stay separate. Keep
the existing ping and pong exchange. Disconnect stalled monitors if queued data exceeds 1 MiB.

Validate each line as for `logs` and write it to stdout for redirection and piping. Ctrl+C closes
only that monitor and exits successfully. On unexpected disconnection, including server shutdown or
45 seconds of silence, report the failure on stderr and exit with code 1 without retrying.

```sh
januslens monitor >> debug.log
januslens monitor | tee -a debug.log
```

## Configuration lifecycle

### Location and initialization (implemented)

The [configuration service](src/config.ts) resolves a single per-user path independently of the
working directory. Keep it reusable by the server and HTTP API without CLI output or exit handling.

- Linux uses `$XDG_CONFIG_HOME/januslens/config.json` when the override is absolute. Otherwise use
  `~/.config/januslens/config.json`.
- Windows uses `%APPDATA%\januslens\config.json`. A missing or drive-relative base is an error.
  Require a fully qualified drive path or UNC share.
- macOS uses `~/Library/Application Support/januslens/config.json`.

The [global npm install hook](scripts/postinstall.js) attempts initialization using the compiled
service. Local development installs skip this step. A hook failure warns and leaves initialization
to the CLI. Every CLI invocation initializes before dispatch, including bare help. On failure,
report the reason on stderr with exit code 1 and leave stdout empty.

Create missing directories recursively and open the file for exclusive creation. Request modes
`0700` for new directories and `0600` for the file where supported. Preserve existing files byte for
byte on every invocation, installation and upgrade. Write these defaults only on creation.

```json
{
    "host": "0.0.0.0",
    "port": 9448,
    "secure": true,
    "tracked": []
}
```

### Reading and validating settings (implemented)

`readConfig` reads an existing JSON file. `parseConfig` accepts text and `validateConfig` accepts a
decoded JSON value. The latter two take a file path for diagnostics and perform no I/O. All three
return `config` with the effective settings and `unknownProperties` with the remaining JSON values.

- Require a JSON object. Apply the initialization defaults to omitted properties in memory. Reject
  explicit `null` and values of the wrong type without coercion.
- Accept IPv4 and unbracketed IPv6 literals using Node's `isIP`. Check hostname labels using their
  ASCII representation, allowing a final dot. Labels contain 1 to 63 letters, digits or hyphens and
  start and end with a letter or digit. Limit the name to 253 characters excluding the final dot.
  Retain the original spelling.
- Require `port` to be an integer from 1 through 65535.
- Require `secure` to be a JSON boolean. Older files inherit `true` without a rewrite. Use HTTPS and
  WSS when true, HTTP and WS when false.
- Require `tracked` to be an array of absolute path strings in the host platform's syntax. Reject
  embedded NULs and paths that depend on a current directory or drive. Keep the first occurrence of
  each exact string, preserving order, case and path spelling.
- Skip DNS resolution, binding, port availability, filesystem checks on tracked paths and Git
  discovery. Those checks belong to operations that need them.

Report missing and unreadable files separately from malformed JSON and invalid settings. Identify
the file and report all detectable property errors together, with array indexes, expected values and
the received scalar or container type. A read never initializes or rewrites the file.

### Atomic configuration writes (implemented)

`writeConfig(changes, file?)` accepts a partial set of known settings and defaults to the per-user
path. It returns `true` after replacement or `false` for an unchanged configuration. Only an
explicit call can update an existing file.

1. Validate the proposal and parse the existing UTF-8 document using the same rules as the reader.
   Reject missing, unreadable, malformed or invalid files. Initialization remains separate.
2. Compare only supplied settings with their effective values, including defaults and path
   deduplication. If all match, skip all writes. Otherwise update only the changed keys in the
   original document. Preserve unknown data, including large numeric values, and leave omitted
   defaults and unrelated path spellings alone.
3. Serialize the complete document as four-space JSON with a final newline. Exclusively create a
   randomly named temporary file in the target directory. For a symlink, use its resolved target and
   keep the link intact.
4. Write the complete file, flush it to disk, close it and call Node's `renameSync` once to replace
   the target. On POSIX systems create the temporary file with mode `0600` and apply the original
   ordinary permission bits before flushing. Windows uses the directory's inherited permissions.
   Custom ACLs and ownership metadata are outside this guarantee.
5. On failure, clean up only the temporary file created by this call. Never delete the destination
   to retry a failed rename. Report cleanup failures alongside the primary error.

### Configuration changes in the initial release

For each CLI update, read the latest configuration from disk immediately before applying the
requested change. Validate the result and save the changed settings through `writeConfig`. For
example, `track` must add a root to the list just read from disk, even if a running server has an
older list in memory.

Atomic replacement keeps readers from seeing a partial application write on filesystems with atomic
rename semantics. **Simultaneous edits may be last-write-wins.** If two writers read the same file,
the later save can overwrite the earlier change without warning. The initial release accepts this
limitation because configuration changes are infrequent. Defer interprocess locking, lock timeouts,
abandoned lock recovery and external editor conflict detection until actual use demonstrates a need.

### Configuration API

`GET /api/config` reads the current file with `readConfig` on every request. Return a JSON object
containing only `host`, `port`, `secure` and `tracked`, with defaults applied and identical paths
deduplicated. These are the saved settings, even when a running listener uses a temporary override.
Apply the shared host and origin checks and `Cache-Control: no-store`.

If the file is missing, unreadable, malformed or invalid, return HTTP 500 with the same generic JSON
error as repository queries. Never return the configuration file location, unknown properties or raw
validation errors. Do not create, repair or rewrite the file during a request.

The API is read-only. The [server information dialog](#server-information-implemented) combines
these settings with the active listener and pending changes from `GET /api/status`.

### Configuration editing and live updates

- `host` and `port` define the listener. `tracked` contains absolute paths to Git working-tree
  roots. Use the directory name as the normal display name. Two roots with the same name remain
  distinct.
- Manage tracking and listener settings with the host CLI or by editing the JSON file on the host.
  Never accept configuration or tracking changes over HTTP or WebSockets.
- Validate input from every source. Report validation and save failures to the caller.
- Watch the configuration while running, including replacements by an editor. Apply valid additions
  and removals immediately. Update available repositories, watchers and subscriptions, and stop
  serving removed roots. Report invalid external edits without overwriting the user's file.
- Host, port and protocol changes require restart. Distinguish saved settings from the active
  listener when they differ. Changing the listening address must never automatically configure
  network access.

HTTP and HTTPS have separate browser origins. Leave preferences and review checkpoints at their
original origin without migration when the listener protocol changes.

## Repository inspection

### Repository status API (implemented)

All repository endpoints reread the validated configuration on every request and send
`Cache-Control: no-store`. Git status runs on demand. No Git commands run on a timer.

- `GET /api/repositories` returns an array in saved order. Each entry has an `id`, `name`, absolute
  `path` and `available` flag using the same check as `list`. An empty list is `[]`. The ID is the
  base64url-encoded SHA-256 of the saved path. It survives reordering, distinguishes same-named
  roots and changes if the path changes. It grants no authority.
- `GET /api/repositories/:id/status` matches the ID against current entries. Only a matching saved
  root can reach Git. The result includes the list entry plus `branch`, `head` (full commit ID),
  `detached`, `unborn` and `files`. A detached HEAD has a null `branch`. An unborn branch keeps its
  name and has a null `head`. A clean tree has an empty `files` array.
- Each file has a repository-relative `path`. `staged` and `unstaged` independently report `added`,
  `modified`, `deleted`, `renamed`, `copied`, `type-changed` or `null`. Renames and copies include
  `originalPath`. The `untracked` and `conflicted` booleans identify entries outside the ordinary
  two-way comparisons. Both change fields are null for these entries.
- Errors use `{ "error": "..." }`. Unknown or removed IDs return 404, unavailable roots 409, missing
  Git 503 and timeouts 504. Configuration and other Git failures return 500. Never return raw
  settings, Git stderr or file contents in these responses.

[Inspection](src/git-status.ts) pins the working tree and its `.git` entry to avoid parent
discovery. It invokes native
`git --no-optional-locks status --porcelain=v2 --branch -z --untracked-files=all` with rename
detection enabled. Parse NUL-delimited records, consuming the extra source path for renames and
copies even when it resembles a header. Fail on invalid UTF-8 instead of silently merging distinct
filenames. Each Git call has a 15-second timeout and a 16 MiB output limit.

For unstaged moves and renames, pair an unstaged deletion with a non-ignored untracked file only
when neither path has staged changes and the match is unique in both directions. Use the bounded
working-file reader and compare the Git blob ID of the raw bytes with the deleted index entry.
Derive the hash algorithm from the index ID length. Exclude protected paths first. Leave ambiguous,
inaccessible, non-regular, oversized and edited files separate. Avoid per-file Git commands,
similarity searches and writes to the index or object database.

Report a match once at the destination with `unstaged: "renamed"` and `originalPath`. Use the
original blob in the working and unstaged comparisons. Set `unchangedMove` to true only when the
mode is also unchanged. For staged renames require equal HEAD and index blobs and modes, with no
unstaged change. Keep mixed changes visible.

Read Git configuration key names to disable external clean and process filters for the request.
Disable hooks, filesystem monitors and Git transports. Filter-dependent files may therefore differ
from a developer's local status. Skip upstream distance calculations and changes inside submodule
working trees. Submodule commit changes remain visible.

### Commit history API (implemented)

`GET /api/repositories/:id/history` returns `head`, `commits` and `nextCursor`. Start with no
cursor. The optional `limit` is a decimal integer from 1 to 100 and defaults to 50. Pass the
URL-encoded `nextCursor` as `cursor` to continue. A null cursor ends the list. An unborn branch
returns a null `head`, an empty list and a null cursor.

- Follow Git's default log order from the current tip, including merged history and detached HEADs.
  Each entry has a full `hash`, ordered `parents` (empty for a root), `author` name, ISO 8601 author
  `date`, `subject` and full `message`. Treat all text as untrusted data.
- Resolve the tip locally on every request. The cursor carries the previous tip and offset. If the
  tip changed, return 409 and ask the caller to restart at the first page. Reject malformed or
  unsupported parameters with 400. The history list never accepts a client-supplied revision.
- Read one extra record to determine whether more commits exist. Use bounded, NUL-delimited
  `git log` output without patches, notes, signature verification or external diff helpers. Listing
  history does not choose a merge parent for comparisons.

### Files changed by a commit

`GET /api/repositories/:id/history/:hash/files` returns `hash`, `parent` and `files`. Supply the
full lowercase commit ID from the history list. Reject revision expressions, abbreviated hashes and
unexpected query parameters with 400. Return 404 if either selected commit is unavailable or no
longer reachable from the current `HEAD`.

- By default compare against the first parent, including for merges. This shows what the merge
  brought into the receiving branch. For a genuine root commit, return `parent: null` and list
  additions against an empty tree. Read the parent from the raw commit header because Git may hide
  it at a shallow boundary. Return 409 if that parent is unavailable locally. Never fetch missing
  history.
- With `?base=<full-commit-hash>`, return `hash`, `base` and `files`. Compare the two trees directly
  in the requested direction, even when the base is newer. Check both IDs against the same captured
  tip. Equal trees yield an empty list. Do not accumulate changes across intervening commits or
  substitute a common ancestor.
- Compare committed trees only. Each file has a repository-relative `path`, a `change` using the
  status API vocabulary, and `additions` and `deletions` counts. Renames include `originalPath`.
  Exclude entries when either path falls inside the private certificate directory.
- Use native `git diff-tree` with rename detection, NUL-delimited raw records and numeric
  statistics. Match both paths before assigning counts. Preserve zero counts for empty text files
  and return null counts for Git-reported binary changes, symlinks and submodules. Disable external
  diff and text conversion helpers. No patches or file contents are returned.

### Directory listings (implemented)

`GET /api/repositories/:id/tree` lists the root. The optional `path` query parameter selects a
slash-separated repository-relative directory. Return `entries` with `name`, `directory`, `link` and
`ignored`. Sort directories first, then files, alphabetically within each group. Unknown repository
IDs return 404. Reject invalid paths with 400 and report missing or inaccessible directories
with 404.

- [Read one directory](src/directory.ts) from the filesystem, including hidden, unchanged, untracked
  and ignored entries. Never enumerate descendants to populate a closed folder. Exclude `.git` at
  every level, including worktree metadata files. Validate each path component, reject absolute
  paths and traversal, verify the physical path and never descend through symlinks.
- Pass the direct child paths to `git check-ignore --stdin -z` in one batch. If Git cannot determine
  ignore status, return the filesystem entries with `ignoreAvailable: false` and show a warning.
  Changing the ignored-file preference never restricts the API.
- The browser merges each level with the existing status response. A deletion can supply a missing
  leaf and missing parents. Mark changed ancestors without walking the filesystem. Directory
  expansion never triggers a new repository-wide status scan.

### File retrieval (implemented)

`GET /api/repositories/:id/file?path=src/cli.ts` returns the repository-relative `path`, UTF-8
`content` and `ignored` (boolean, or `null` if Git cannot determine it). Read the current working
file on demand, including untracked, hidden and ignored files. Preserve the BOM, tabs, blank lines,
trailing whitespace and original line endings. An empty file returns an empty string.

- Require one slash-separated relative path. Reuse [directory containment checks](src/directory.ts)
  through the final component. Refuse links, directories, special files and Git metadata. Verify the
  opened file matches the inspected file. Never serve repository trees as static assets.
- Bound the read to 1 MiB plus one detection byte even if the file grows. Reject larger files
  with 413. Reject malformed UTF-8 and binary-looking data (NUL or other low control bytes outside
  the whitespace range) with 415. This is a text heuristic, not general file format detection.
- Return 400 for invalid paths, 403 for permission failures and 404 for missing or deleted files.
  Keep content in JSON with MIME sniffing disabled. Do not return partial text on failure.

### Further inspection requirements

Support multiple tracked working trees. A reviewer can switch repositories without mixing their
files, live updates or personal state. Expose each repository's name, path, current branch, `HEAD`
commit, working-tree status, commit history, file tree and file contents.

Report staged, unstaged and untracked changes. Identify additions, modifications, deletions, renames
and merge conflicts. A path can have both staged and unstaged edits. Preserve both dimensions and
keep them separate from review status. Include per-file addition and deletion counts where
meaningful. Represent missing baselines and detached or unborn branches honestly.

Use native Git with machine-readable output where available. Preserve filename boundaries, including
whitespace, newlines, unusual characters and leading dashes. Prefer NUL-delimited path records where
supported. Respect ignore rules in Git status. The filesystem explorer includes ignored paths.
Enforce the same containment and metadata rules for tree listings, direct reads, comparisons and
local Markdown resources. See [Trust and safety](#trust-and-safety).

### Comparison modes

| Mode                     | Base                             | Target                                                                                  |
| ------------------------ | -------------------------------- | --------------------------------------------------------------------------------------- |
| All working-tree changes | `HEAD`                           | Current working tree, including staged edits still present and eligible untracked files |
| Unstaged                 | Index                            | Current working tree                                                                    |
| Staged                   | `HEAD`                           | Index                                                                                   |
| Latest commit            | Previous committed version       | `HEAD`                                                                                  |
| Selected commits         | Selected base commit             | Selected target commit                                                                  |
| Since review             | Reconstructed browser checkpoint | Current file version fetched for comparison                                             |
| Complete file            | No comparison                    | Full current contents                                                                   |

Show the selected baseline and target clearly. Preserve the distinction between a missing file and
an empty file. Present new and deleted files as one-sided changes and show both paths for renames.
Describe binary changes without decoding arbitrary bytes as text or inventing line counts. A root
commit or repository without `HEAD` must not crash the viewer. Use a merge's first parent when
showing what the merge introduced. Explain missing history when the baseline is unavailable.

Unified diffs are the primary mobile presentation. Offer an optional side-by-side view on larger
displays. Both views must agree on content, line numbers and expandable unchanged sections.

### Git comparisons (implemented)

`GET /api/repositories/:id/diff?path=src/cli.ts&mode=working` accepts a validated relative file path
and one of `working` (default), `unstaged` or `staged`. The browser handles checkpoint comparisons
locally. [Resolve the Git versions](src/git-diff.ts) from fresh status for the configured
repository.

- Detect renames across the whole repository before selecting the exact path. Use the modes and full
  object IDs from porcelain v2 for the relevant sides. Accept no revision or object ID from the
  client. Read raw blobs with `git cat-file` after checking their size. Skip replacement objects,
  external diff drivers, text conversion and configured executable filters. Compare working-tree
  bytes as stored on disk, including any line-ending differences.
- Apply the source viewer's path, UTF-8, binary and 1 MiB checks to each version. Return 413 for an
  oversized version. Allow missing working files for deletions. For `state: text`, return `before`
  and `after` as strings, with `null` for an absent version, including a missing `HEAD` on an unborn
  branch. Include untracked files in both comparisons against disk. Supply `originalPath` when the
  selected comparison crosses a rename.
- Report `unchanged`, `metadata` (rename or mode only), `binary`, `ignored`, `conflict` or
  `unsupported` separately. For `metadata` with a UTF-8 text target, include `after` and `contentId`
  from the comparison so the reviewer can checkpoint that exact version at the destination path
  without switching to Source. Omit both for binary targets. Unresolved index stages have no
  ordinary two-way comparison. Leave Source available for regular working files.

### Historical file comparisons (implemented)

`GET /api/repositories/:id/history/:target/diff?path=src/cli.ts` returns one comparison using
committed versions only. History opens a changed file against the selected commit's first parent,
the empty tree or an explicitly selected base.

- Use `latest` to select the current tip or pass a full lowercase commit hash from history. Omit
  `base` for the [first-parent and root rules](#files-changed-by-a-commit). An optional `base` takes
  a full commit hash and compares directly from that commit to the target in the requested
  direction. Both IDs must be reachable from the same captured `HEAD`.
- Pass the URL-encoded target path, or the former path for a deletion. Detect renames across the
  whole comparison before selecting the exact path. Use the raw Git blob IDs and modes internally.
  Exclude private certificate paths on both sides, Git metadata, links and submodule contents.
- Return `mode: history`, resolved `target` and `base` IDs (null base for a root), `path`, `state`
  and, where applicable, `change` and `originalPath`. Reuse the working diff's text, binary,
  metadata, unchanged and unsupported states. Text includes `before`, `after`, `modeChanged` and the
  target `contentId`. A missing side is null and an empty text file is an empty string.
- Reject malformed requests with 400. Return 404 for unavailable selections, an unborn branch or an
  absent file, 409 for a missing first parent and 413 if either changed version exceeds 1 MiB. Never
  substitute a working file or index entry.

## Review checkpoints and annotations

A checkpoint is the exact version of one file that the reviewer accepted. Git can stay at the same
commit throughout many rounds of review. Keep the current checkpoint for each stable repository
identity and file path in IndexedDB. A display name alone cannot identify a repository.

Each checkpoint must contain the reviewed file contents or enough information to reconstruct them, a
content identifier, relevant Git baseline information and the review timestamp. A hash or a
reference to a mutable file alone is insufficient. Support uncommitted and untracked files. Preserve
review data through normal reloads and browser restarts. A second device has its own review state.

### Browser checkpoints (implemented)

[IndexedDB](src/review.ts) stores one record in `januslens.checkpoints` keyed by the configured
repository ID and exact relative path. Each record contains the original text, SHA-256 content
identifier, timestamp in milliseconds, Git tip and committed content identifier when available.
Represent an accepted deletion with null content and identifier. An empty string has its own digest.
The repository key follows the saved root path across restarts. Separate worktrees get separate
keys. A branch switch or reuse of a path can bring back a prior checkpoint. Renames leave the
checkpoint under the original name. No path migration or history search runs.

- Capture the displayed Source text, the original text behind Rendered or the exact Diff target,
  including the index when reviewing Staged. Enable review for a displayed empty file or a deletion
  diff. Disable it on failed, binary, oversized or unavailable views. Keep only the latest reviewed
  version in this browser profile and origin. Never send saved contents or digests to the server.
- Replace records with a single put. Wait for transaction completion before reporting success. Check
  the saved timestamp and identifier inside the deletion transaction to avoid clearing a newer
  review. Report storage errors, retain the prior checkpoint on rollback and keep reading available
  without IndexedDB. Site data may include sensitive contents of ignored files.
- The source and text diff responses include the target `contentId`. Compute SHA-256 server-side
  over the original UTF-8 bytes so ordinary HTTP on the LAN requires no secure-context browser API.
  `GET /api/repositories/:id/versions?path=...` returns the path and working content digest. With
  `head=1`, pin the current commit and look up its regular file using literal `git ls-tree -z` and
  bounded raw blob reads. Return `head` and `committed` when verified. Null distinguishes absence
  from empty text. Omit unavailable digests. Apply the existing path and 1 MiB limits. This
  read-only query has no knowledge of a user's checkpoints.
- At review time check the working and committed identifiers separately from the captured target. On
  load, manual refresh, reconnect or a new tip, verify saved paths in batches of six. For ordinary
  file events limit verification to affected paths. Check committed contents again when the tip
  differs. Remove a checkpoint only if the inspected tip agrees with status, the verified committed
  contents differ from the original Git baseline and they match the checkpoint exactly. An unborn
  branch starts with an absent baseline. Preserve inconclusive results. Raw line endings and filter
  transformations count as differences.
- Prefer **Review checkpoint** on opening a changed path. Pass the saved text and current working
  version to the existing diff renderer, including for ignored files. Preserve explicit Git
  comparisons on refresh. Keep the selected reading position after a save. Recompute the comparison
  on refresh or a new selection. Abort superseded reads.

### What the reviewer accepts

Bind the review action to the underlying file version used to render the view. Preserve that version
while the reader expands context, switches presentations or receives updates. Store the underlying
content, independent of highlighting, wrapping, Markdown rendering or omitted diff context. Never
reread the latest disk contents to decide what the user just reviewed.

- **Mark reviewed** saves the displayed version. Reviewing a newer displayed version replaces the
  previous checkpoint. A failed save must not claim success.
- **Mark all displayed versions reviewed** (planned) applies the same rule to each version actually
  presented. A filename in a list, an undisplayed file or a newer version received in the background
  does not qualify. Never automatically accept unseen changes.
- **Clear checkpoint** removes the selected baseline and restores comparison with Git `HEAD`.
- **Annotate** (planned) records a basic personal note in IndexedDB for the relevant repository and
  file. Line-level anchoring and feedback export are outside this release.

### Review state and Git events

| Personal state       | Meaning                                                                            |
| -------------------- | ---------------------------------------------------------------------------------- |
| Unreviewed           | No applicable checkpoint exists for the file under review.                         |
| Reviewed             | The current version matches the saved reviewed content.                            |
| Changed since review | The current version differs. Keep the checkpoint available as the comparison base. |

Show ○, ✓ and ↻ respectively in Explorer and Changes. Use ? for an inconclusive check. Remember
**Hide reviewed files** in `januslens.hideReviewed`. Hide only verified matches in Changes. Include
changed checkpoint paths outside Git's status list without inflating Git counts. An edit invalidates
the matching status and makes the file eligible for review again, even if the user has kept the
older diff open. A change notification alone cannot establish content equality. Keep Git status
visible independently of these states.

When a commit records the exact reviewed content of that file, automatically clear the redundant
checkpoint. Compare the committed file with the saved version, accounting for the relevant Git
baseline. A branch tip change alone is insufficient. A commit of another file must leave this
checkpoint intact. A differing committed version must leave the checkpoint available even if the
working tree is clean. A failed or inconclusive comparison must never discard review data.

### Acceptance example

Suppose `HEAD` contains version A of `parser.ts`. The browser displays B. A later save writes C
while the reviewer is still reading B. The following outcomes must be independently reproducible.

| Event                                                     | Required result                                                                                     |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| The reviewer marks B reviewed after C reaches disk.       | Save B. Leave the reader in place and offer a refresh. Refresh shows B → C as changed since review. |
| The reviewer accepts the refreshed C.                     | Replace B with C. The matching version is reviewed.                                                 |
| An unrelated file is committed while B is the checkpoint. | Retain B.                                                                                           |
| Git commits B from the index while C remains on disk.     | Clear B as redundant. The normal `HEAD` comparison still exposes B → C.                             |
| Git commits C while B is the checkpoint.                  | Retain B and allow B → C even if Git now reports a clean tree.                                      |
| The reviewer clears B manually.                           | Resume comparison against the current `HEAD`.                                                       |

These checkpoints are short-term personal state. Clearing site data can remove copies of reviewed
content and annotations. No long-term history or cross-device synchronization is required.

## Live monitoring and continuity

The [monitor](src/monitor.ts) shares one Chokidar watcher per configured root across browsers. Use
native notifications without following symlinks or polling. Include ignored files and skip
`node_modules`, `dist`, `coverage`, `.next` and `.cache`. These exclusions have no effect on
Explorer access. Watch Git's index, HEAD, local branch refs, packed refs and local exclude file. For
linked working trees, resolve Git's private and common directories once when attaching the watcher.
Debounce bursts for 200 ms. Filesystem events never run status queries directly.

Watch the settings file through its parent so atomic replacements are visible. Reconcile roots and
subscriptions after edits. A missing root stays configured and can resume when it returns. Invalid
settings interrupt access until corrected. Watcher errors request a fresh check and leave HTTP
available. Manual refresh covers missed events and platforms with limited filesystem notifications.
On shutdown stop timers, close watchers and close upgraded connections before waiting for HTTP.

The application listener accepts WebSockets at `/ws` on the same port. The browser uses `ws:` for
HTTP pages and `wss:` for HTTPS pages. Use small JSON messages with no history, acknowledgements or
persistent event state.

- Send `{"type":"subscribe","id":"…"}` with one configured repository ID or `null` to unsubscribe.
  Replace the previous subscription. Reject invalid messages and cap incoming payloads at 1 KiB.
- Broadcast `configuration` notices to workspace clients. Send `repository` notices only to
  subscribers for that `id`. Include a `git` metadata flag and up to 64 relative `paths` as hints. A
  null path list requests a full check. Retrieve all repository data over HTTP.
- Send `ping` every 20 seconds and retire peers missing a `pong` at the next interval. The
  [browser](src/live.ts) allows 10 seconds to connect and 45 seconds of silence. Retry from 500 ms
  up to 10 seconds. Suspend hidden pages, then reconnect, resubscribe and reread state on return.
  Keep manual refresh independent of socket health.

Serialize automatic refreshes and merge pending notices. Reconcile Git decorations, affected open
folders, the Changes queue and checkpoints. Keep the selected document and scroll position intact.
Compare the displayed content identifier with the working version for source and previews. Check the
saved baseline too for checkpoint comparisons. For Git diffs, compare the HTTP `HEAD` response
status and ETag with the displayed response so both sides count. Offer **New changes available**
only for a changed view. Refresh intentionally to replace it. A live update never changes the target
captured by **Mark reviewed**.

If a new file or diff request fails because the server is unreachable, show **Server unavailable**
and keep **Mark reviewed** disabled until a version loads. Retry only the latest failed selection on
reconnect, using the usual file and checkpoint comparison logic. A successful load or a change of
selection or repository cancels the pending retry. Never cache documents for recovery.

**Physical mobile verification passed.** The maintainer tested a physical mobile browser against the
Linux server. External edits triggered **New changes available** while the displayed version stayed
in place. The browser detected Git and filesystem changes, updated checkpoint comparisons and
reconnected automatically after a server restart. The
[roadmap](ROADMAP.md#54-live-reading-and-recovery) records the verified workflows.

## Mobile review interface

### Repository status viewer (implemented)

The [viewer](src/viewer.ts) uses the [status API](#repository-status-api-implemented) on initial
load, repository selection, live updates and manual refresh. **Refresh** fetches the list again
before checking the selected root. Cancel superseded requests and discard late responses. Clear the
previous status during a switch or error.

- In the **Settings** repository picker, show each name above its absolute path to distinguish
  same-named roots. Label unavailable entries and keep them selectable. Remember the selected ID in
  `januslens.repository` in localStorage. Fall back to memory when storage is blocked.
- On load, open the remembered repository if available, then prefer the first available root. Keep
  unavailable roots selectable. Preserve the current selection on refresh while it remains tracked,
  including if it becomes unavailable.
- Show the path, branch, abbreviated HEAD, last update and counts in Settings. Show one row per file
  in Changes. Label detached HEAD and branches with no commits. Show the original path on renames
  and the specific change for each state. A file can contribute to both staged and unstaged counts
  while counting once toward the total.
- Distinguish loading, an empty list, an unavailable repository, a clean tree and a failed request.
  Use text nodes for repository values and error messages. Keep labels readable without color. Wrap
  long names and paths, stacking the change and state labels on small screens.

### Server information (implemented)

Opening Settings requests `/api/status` for the version and amber restart indicator. **Server
information** opens a read-only modal above Settings. Request fresh status and `/api/config`
together. Show the header's live connection state, [formatted uptime](src/uptime.ts), total tracked
roots including unavailable ones, and active and saved protocol, address and port. Identify
`--insecure` independently of the restart warning.

Use `pendingRestart` to highlight affected saved values. An empty list clears the warning. If
settings cannot be read, keep available listener details and report the failure. While Settings is
open, refresh on configuration notifications and WebSocket reconnection. Fetch saved settings only
with the dialog open. While connected, advance uptime once per second using elapsed browser time
since the last server reading. Pause on disconnect and resync on reconnection. Stop the timer when
the dialog closes. Do not poll. Discard superseded responses. Closing the dialog with its close
button, an outside tap or Escape returns focus to the button in Settings without changing the
workspace.

### Sidebar navigation (implemented)

Keep the sidebar toggle, logo, connection state and Settings gear in a single-line header. Use the
repository's directory name and current branch from the existing viewer state. Show Detached HEAD or
the unborn branch name with No commits yet as appropriate. On narrow screens keep the connection dot
and accessible status text. Truncate the branch before the repository name. Keep the repository and
branch above the sidebar tabs too.

With no repository selected, use JanusLens for the heading and browser title. Otherwise use
`repository — JanusLens` for the title or `filename — repository — JanusLens` with a file selected.

Open Settings as a right-side modal drawer. Keep focus inside and support Escape, outside dismissal
and a close button. Repository selection and manual refresh close the drawer. The font size and
wrapping controls share the toolbar's browser preferences. Selecting a repository changes only which
tracked root this browser is viewing.

The repository and comparison pickers share a dark, scrollable listbox using the browser's Popover
API. Mark the current choice with a checkmark and a highlighted row. Keep keyboard focus distinct
from selection. Support arrow keys, Home, End and typing a name prefix. Activate a row with a tap,
Enter or Space. Escape or an outside tap dismisses the list without changing the view. Show a short
explanation under each comparison name and offer the checkpoint when one exists.

Use **Explorer** for the on-demand directory tree and **Changes** for the existing status list. In
Explorer, keep unchanged names neutral. Use yellow `M`, green `A` or `U`, red struck-through `D`,
blue `R`, red `!` and muted `I` for modified, added, untracked, deleted, renamed, conflicted and
ignored paths respectively. Identify staged changes explicitly and keep both markers on mixed files.
Show a subtle dot next to changed directories.

In Changes, label unchanged renames **Move only**. Show **Hide unchanged moves** only when the
selected repository's unfiltered status includes an unchanged move. The filter defaults to off and
persists in `januslens.hideMoves` even while hidden. Apply it alongside **Hide reviewed files**
without changing Explorer, summary counts or review state. Reevaluate both filters on live updates.

Select a file in Explorer or Changes to read its working-tree version. Preserve expanded folders and
list scroll position. Remember the expansion set and selected path per repository ID in
localStorage. Save the mode, ignored-file preference (initially visible), desktop width and
visibility per browser origin. The resizable desktop sidebar and main pane scroll independently.
Below 48 rem use a drawer with a close button, outside dismissal, Escape and automatic dismissal on
selection.

For working files, the toolbar arrows visit each path once in Changes display order, skipping rows
hidden by either filter. A staged deletion and an untracked replacement at the same path share one
stop. When a review hides the current row, keep its position so both directions still reach the
nearest visible file. Recalculate destinations on filter changes, reviews and live updates without
advancing or replacing the document. Disable unavailable directions and hide the arrows when neither
direction is available. Preserve the active Git comparison, review state and sidebar scroll
position.

**History** reads the [commit history API](#commit-history-api-implemented) only when the tab is
visible. Show subjects, nine-character hashes, authors and local dates as text. Preserve the list
and its scroll position across tab changes. Save the selected tab with the existing sidebar mode
preference.

Selecting a commit opens its full message, author, local date and time, and full hash in the
sidebar. Fetch [changed files](#files-changed-by-a-commit) on selection. Identify a root commit or
the comparison parent, explicitly labeling the first parent for merges. Show paths, change types,
rename origins and available line counts, including zero. Render all Git text as text. Keep the
drawer and active document open until the user selects a changed file.

**Compare commits** uses the same paginated list. Choose a base, then a target. Keep the first
choice visible while browsing older pages. Show the two roles, abbreviated hashes and subjects above
the changed files. Allow replacing either choice or swapping the direction. Cancel returns to
ordinary commit browsing. Abort obsolete file lists and keep selections local to the active
repository. A new tip resets a pending choice and preserves an open comparison.

**Back to history** cancels any pending file request and restores the loaded pages, scroll position
and keyboard focus. A live tip change refreshes the list while leaving open commit details in place.
In that case Back shows the newest page.

Append older pages on **Load more commits**. Provide loading, empty and error states with a retry
action for failures. Cancel and discard stale requests on repository switches and manual refresh.
Restart at the first page when the tip moves or Git rejects an expired cursor. Ordinary working
edits leave history alone. Live history updates must preserve the displayed document.

### Source viewer (implemented)

With a file selected, display its relative path once in a single-line breadcrumb. Reveal the
filename on selection and allow horizontal scrolling back to the parents. Keep Git status outside
the scroller with independent staged and unstaged indicators. Combine view modes, review status and
actions in one toolbar. Adapt to the available pane width, keeping **Mark reviewed** directly
accessible. Move secondary controls into **More file controls** on narrow panes. Provide accessible
names and tooltips for icon buttons. On manual refresh, reload the selected file and status. Restore
the reading position and the sidebar scroll after expanded folders load. Cancel earlier file
requests on selection, refresh or repository change and ignore their late responses.

- [Render source](src/source.ts) with the local Highlight.js grammar chosen by filename or
  extension. Use plain text for unknown languages, highlighting failures or text above 200,000
  UTF-16 code units. Above 50,000 logical lines, offer whole-file copy without building the rows.
- Never insert source or generated markup into the page as HTML. Parse the highlighting output
  separately, verify the text matches, then construct text nodes and token spans. The Source view
  treats Markdown and HTML as text. Use one gutter number per logical line. Keep indentation and
  blank lines selectable and normalize line endings only for display.
- Wrap below 48 rem by default. Otherwise allow horizontal scrolling inside the code pane. Remember
  explicit wrapping and code size (8–24 px, initially 14 px) in `januslens.wrap` and
  `januslens.fontSize` in localStorage. Never store source text as a preference.
- Copy from the original response. Try the Clipboard API and fall back to a plain-text copy event
  for HTTP LAN pages. Report failure if the browser blocks copying.
- Open PNG, JPEG, GIF and WebP previews through the bounded image endpoint. Fit images inside the
  viewer without changing their aspect ratio. Keep binary files out of text checkpoints. For SVG,
  render the exact loaded UTF-8 source as an image and retain Source, Diff, copy and review. Allow
  data URLs only for images. Never insert repository SVG into the page as markup. Switching SVG
  views leaves the Markdown preference unchanged.

### Diff viewer (implemented)

Offer **Diff** beside Source for every file. Keep the selected comparison while browsing files and
on manual refresh. Abort superseded requests and check their signals before updating the view. Keep
the Markdown preference independent. Reuse the source font size and wrapping preferences.

Selecting a changed file in **History** closes the mobile drawer and opens the existing diff viewer.
Request the full commit ID and exact path. Verify the returned path, target and base against the
selection. Show the abbreviated base → target IDs, using **Empty tree** for a root. Use the commit's
change type and rename paths. Keep the comparison fixed during live updates and request the same
commit on manual refresh. For two chosen commits, pass the same explicit base when requesting the
list and each file diff. Match the selected file by both revisions and path. Changing the sidebar
comparison alone must leave the displayed document intact. Report unavailable history without
falling back to working files.

Pin the ordered file paths alongside the open comparison. Previous and Next follow that list without
wrapping, independent of Changes filters and subsequent sidebar selections. Disable each arrow at
its end of the list and hide both for a single file. Keep navigation available across live updates
and manual refresh.

Historical diffs are read-only. Keep working-file controls and checkpoints separate while review
semantics for history remain open. Preserve the saved working path and comparison preference. Select
a file in Explorer or Changes to resume working-tree review.

- [Prepare the diff](src/diff.ts) from two texts in the browser. Use jsdiff for line alignment,
  addition and deletion counts and changed words, with three context lines beside each change. Keep
  the alignment and expanded sections when switching between unified and side-by-side layouts. Offer
  the latter at 840 CSS pixels of available main pane width.
- Highlight each version with the source tokenizer. Build text nodes and marks within those tokens.
  Give each logical line one gutter, including when it wraps. Keep horizontal scrolling in the pane.
- Apply the source line limit to each version. Give line matching a 750 ms budget and report a
  failed comparison explicitly. Fall back to line coloring for pairs over 8,192 combined characters
  or more than 128 word edits. Normalize lone carriage returns for display.

### Review workspace requirements

Use a dark, high-contrast interface with readable typography and touch targets sized for mobile
interaction. Preserve scroll position and avoid disruptive reordering or jumps as data arrives. Keep
essential controls usable on a narrow screen without relying on hover.

| Task                | Required interface                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Choose a repository | Selector, status overview, changed-file list with Git and review states, file browser and commit history                                          |
| Read code           | Syntax highlighting, line numbers, adjustable code font size, toggleable line wrapping, copy code or full file contents                           |
| Compare versions    | Comparison selection, unified diffs, expandable unchanged sections, optional desktop side-by-side view, previous and next changed-file navigation |
| Review              | Review indicators, hide-reviewed filter, individual and bulk review actions, checkpoint comparison and clearing, basic annotations                |
| Stay oriented       | Connection status, newer-version notice and intentional refresh                                                                                   |
| Inspect server      | Read-only active and saved listener settings, temporary overrides and pending restart information                                                 |

Keep presentation preferences in localStorage. Rendered text and copied source must remain faithful
to the file. A view change must never mark content reviewed.

### Markdown (implemented)

Offer **Rendered** and **Source** for `.md`, `.markdown`, `.mdown`, `.mkd` and `.mkdn` files,
case-insensitively. Default to Rendered and remember an explicit choice in `januslens.markdown`.
Build each view from the same loaded text. Keep both only for the current selection, discard them on
refresh or navigation and copy the original text in either mode. Keep wrapping, font size and line
numbers in Source. **Diff** compares Markdown text. All three views share the file's checkpoint.

- [Render Markdown](src/markdown.ts) with Marked's GitHub Flavored Markdown support. Use
  proportional body text, disabled task checkboxes, and monospaced inline and block code. Scroll
  wide tables and code blocks inside the document. Apply the existing Highlight.js renderer to
  labeled fences. Unknown languages remain text.
- Parse into inert template content. Sanitize with DOMPurify before mounting any nodes, allowing
  only document elements and selected attributes. Drop scripts, styles, embeds, event handlers, IDs
  and resource-loading attributes. Remove author classes after reading fence languages. On rendering
  failure, offer Source. Never fall back to displaying unsanitized markup.
- Allow HTTP and HTTPS links in new tabs with `noopener noreferrer`. Handle simple same-document
  heading fragments inside the article. Resolve relative file links against the Markdown directory
  and use the workspace selection handler. Cross-file links open the file without navigating to a
  fragment. Reject absolute paths, other schemes, Git metadata and references that escape the root.
- Rebuild local image URLs only through `GET /api/repositories/:id/image?path=...`. This endpoint
  uses the same configured root, physical path checks and 1 MiB read limit as source files. Accept
  PNG, JPEG, GIF and WebP signatures or an SVG root in a `.svg` file. Unsupported types return 415.
  Return image bytes with a fixed MIME type, sniffing disabled, same-origin resource policy,
  attachment disposition and a sandboxed CSP blocking script and subresource loading. Never inline
  repository SVG markup. Replace blocked or failed images with text. Never fetch external images,
  including through a server proxy.

## Trust and safety

**The initial release assumes a trusted local network.** The default `0.0.0.0:9448` binds all IPv4
interfaces. There is no authentication, account system or role-based authorization. Anyone who can
reach the server can list the configured repositories, browse their directories and read supported
files. The configuration endpoint exposes the effective saved listener settings and tracked paths.
Restrict changes to the host so a remote reviewer cannot expand access to additional repositories,
change network exposure or disable HTTPS.

**Git-ignored files are intentionally accessible.** This includes the contents of hidden files,
`AGENTS.md`, `.env` and other files that may contain secrets. Git ignore rules and **Show ignored
files** provide no confidentiality or access control. Use only trusted networks and consider the
sensitivity of every file before tracking a repository.

Make that exposure clear to operators. Users control network reachability and are responsible for
securing any external access. Never configure port forwarding, UPnP, tunnels or public exposure
automatically. Apply the following protections even on a trusted network.

- Validate HTTP requests, WebSocket handshakes, subscriptions and configuration input at runtime.
  Accept IP literals, localhost, the system hostname, its `.local` name and the configured listener
  hostname on the active port. Derive the expected origin scheme from the socket and ignore proxy
  headers. Require matching origins when present and always require a matching Origin for WebSocket
  upgrades. These checks limit cross-origin access and DNS rebinding. Any directly connected client
  still has access.
- Restrict inspection to currently configured roots. Validate tracking targets as Git working trees.
  Reject traversal, absolute path escapes and indirect escapes through links or equivalent platform
  mechanisms. Never expose Git's internal files through the browser or alternate content routes.
- Select supported Git operations in the application. Pass arguments directly to child processes
  without shell interpolation. Distinguish options, revisions and literal paths. Never accept an
  arbitrary command or execute repository code, hooks, external diff tools or other untrusted
  helpers during inspection.
- Treat filenames, commit messages, diffs, source, annotations and Markdown as data throughout the
  rendering pipeline. Keep private code and credentials out of external requests and diagnostics.
- Limit intentional server-side writes to application configuration and certificate material.
  Inspection must leave repository content, staging and history alone. This is an initial scope
  restriction. Avoid building either a speculative write API or a permanent architectural barrier to
  separately approved Git management.

## Development and testing conventions

Use the Phase 0 Pacific Wharf tooling inherited from Mercury. The development baseline is Node.js 26
LTS with npm. The package declares `node >=26.13.0`. Keep dependency changes deliberate and use the
npm lockfile for reproducible installs.

- Write strict TypeScript ES modules. The current Node build uses ES2025, NodeNext, erasable syntax,
  verbatim module syntax and relative import extension rewriting. Keep type checking separate from
  execution. Build `src/` into `dist/` and exclude tests from production output.
- Place tests in `tests/**/*.test.ts`. Import helpers explicitly from `@jest/globals`. Run Jest
  directly on TypeScript with ESM support. Jest clears mock calls and restores spies before each
  test and reports V8 coverage to the terminal. Compare source and compiled CLI stdout, stderr and
  exit codes from outside the checkout for help, version, unavailable servers and invalid input.
- Follow the flat ESLint rules and TSDoc requirements for functions, classes and methods. Warnings
  fail lint. Use Prettier for LF endings, four-space indentation, single quotes in TypeScript, no
  semicolons or trailing commas, and Markdown wrapping at 100 columns. Respect file-specific
  overrides.
- Test each behavior and its failure paths in the phase that introduces it. Use disposable
  repositories, synthetic data, isolated configuration and controlled connections. Tests must leave
  developer repositories, settings and credentials alone. Verify both source execution and compiled
  artifacts. A simulated disconnect or mocked platform does not establish physical device or OS
  compatibility.
- Git comparison tests stage synthetic files, commit a baseline and create conflict entries only
  inside disposable repositories with isolated Git settings.
- Set `JANUSLENS_CHROMIUM` to a local Chromium executable before `npm test` to include the browser
  integration tests for responsive navigation, Markdown, Diff, IndexedDB review and live recovery.
  Each runs headlessly with a disposable profile, an isolated repository and a loopback listener.
  The default suite needs no browser installation.

| Check               | Purpose                                                                              |
| ------------------- | ------------------------------------------------------------------------------------ |
| `npm run lint`      | Enforce JavaScript, TypeScript, TSDoc, Jest and formatting rules with zero warnings. |
| `npm run format`    | Apply Prettier to source, tests and documentation.                                   |
| `npm run typecheck` | Check source and tests without emitting files.                                       |
| `npm test`          | Execute Jest and report coverage.                                                    |
| `npm run build`     | Compile production code and set executable permissions on the CLI.                   |

Review the formatter's changes. Use `npm run format:check` for a read-only check and
`npm run lint:fix` for intentional lint fixes. Keep building separate from running services,
deploying and publishing. Document actual test outcomes and gaps. The [roadmap](ROADMAP.md)
specifies the behavior to verify in each phase.

## Open decisions

Resolve consequential choices with the maintainer before implementing the affected behavior. Routine
implementation details can follow the conventions above.

- **Review semantics.** Specify checkpoint behavior for historical views, bulk eligibility for
  partially displayed files, note lifecycle, storage limits and quota failures. Preserve the
  displayed-version guarantee in every case.
- **Release.** Set supported Git and browser versions, cross-platform validation targets and the
  build-before-pack workflow.

## Beyond the initial release

Potential extensions include line-level review annotations, consolidated feedback export for coding
agents, long-term checkpoint history, commit graph visualization, file search, repository-wide code
search, a recent activity timeline, advanced rendered Markdown comparisons and optional Git
management or repository modification tools. Cross-device review synchronization is also outside the
initial scope. These ideas carry no phase commitment. Do not build placeholders for them.

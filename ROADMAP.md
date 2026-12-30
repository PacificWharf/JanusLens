# JanusLens roadmap

[Technical specification](DEVELOPMENT.md) · [Project overview](README.md)

Each numbered checklist item is an independently reviewable assignment. Work can proceed out of
order when dependencies allow. A command's help and argument validation can ship before its
operation. The [command contract](DEVELOPMENT.md#command-contract) records current availability.

Test each behavior and its failure paths as you implement it. Use isolated fixtures and run the
[applicable development checks](DEVELOPMENT.md#development-and-testing-conventions). Record results
and gaps with each work item. Consult the [open decisions](DEVELOPMENT.md#open-decisions) before
implementing affected behavior. Completing a phase does not authorize the next phase or publication.

## Release targets

- **1.1.0** includes Git history and comparisons (3.4.2.1–3.4.2.3 and 5.1.2.3.1–5.1.2.3.4).
  Reviewers can browse commits, inspect changed files and compare any two commits.
- **1.2.0** covers read-only configuration reporting and diagnostics. The host operator controls
  listener settings and repository tracking.
- **1.3.0** completes Phase 5 with changed-file navigation and a read-only server information dialog
  in Settings.

### 1.3.0 commit plan

Review each implementation commit independently on mobile and desktop.

| Commit | Roadmap items | Scope                                                    |
| -----: | ------------- | -------------------------------------------------------- |
|      1 | 5.3.1.2.1     | Navigate working files in Changes order                  |
|      2 | 5.3.1.2.2     | Respect review filters and live changes while navigating |
|      3 | 5.3.1.2.3     | Navigate files within a pinned historical comparison     |
|      4 | 5.5.1, 5.5.2  | Show live server information and restart indicators      |
|      5 | Release       | Prepare JanusLens 1.3.0                                  |

Before the version bump, review the integrated workflows, documentation and production audit. Verify
the final clean build, package contents, isolated install and upgrade from 1.2.0.

### 1.2.0 commit plan

Review and verify each commit independently. The Phase 4 checklists below define the acceptance
criteria.

| Commit | Roadmap items | Scope                                                   |
| -----: | ------------- | ------------------------------------------------------- |
|      1 | 4.3.1.1       | Read saved settings over HTTP                           |
|      2 | 4.3.3         | Report pending restarts in the API and CLI              |
|      3 | 4.7.1         | Build the bounded in-memory log buffer                  |
|      4 | 4.7.2, 4.7.4  | Record server events and discard history on shutdown    |
|      5 | 4.7.3         | Suppress and summarize repetitive errors                |
|      6 | 4.8.1.1       | Retrieve retained logs over HTTP                        |
|      7 | 4.8.1.2       | Implement `januslens logs`                              |
|      8 | 4.8.2, 4.8.3  | Stream live logs and handle monitor disconnection       |
|      9 | 4.10.2        | Record manual device trust and fingerprint verification |

After review, run the full checks, verify the integrated workflows and review public documentation.
Verify a clean build and isolated package installation before preparing the 1.2.0 version bump.
Check the final package before release. Git and publication operations require separate approval.

## Phase 0 — Development environment

### 0.1 Package and build

- [x] **0.1.1** Initialize the `januslens` npm package, CLI entry point and lockfile.
- [x] **0.1.2** Compile strict TypeScript ES modules and verify the initial CLI scaffold.

### 0.2 Development checks

- [x] **0.2.1** Verify Jest, ESLint, Prettier, type checking and the initial build on Node.js 26
      LTS.
- [x] **0.2.2** Confirm the npm package dry run includes the executable and excludes private files.

## Phase 1 — Project specification and documentation

### 1.1 Public overview

- [x] **1.1.1** Introduce JanusLens in the README with its logo, purpose and FAQ. Separate available
      tooling from planned features.
- [x] **1.1.2** Document intended installation, CLI usage, configuration and unauthenticated network
      exposure.

### 1.2 Technical specification

- [x] **1.2.1** Define the initial architecture, trust boundaries, development conventions and open
      decisions.
- [x] **1.2.2** Specify review states and checkpoint behavior when files change during review or
      commits occur.

### 1.3 Roadmap and documentation checks

- [x] **1.3.1** Give each phase verifiable outcomes and place tests alongside implementation.
- [x] **1.3.2** Verify local links, logo, settings examples and formatting. Confirm public documents
      are trackable and private instructions stay ignored.
- [x] **1.3.3** Confirm the MIT license, dependencies and application code are unchanged.

## Phase 2 — CLI and configuration management

### 2.1 Configuration location, initialization and validation

- [x] **2.1.1** Resolve the per-user configuration path on Linux, Windows and macOS. Verify XDG
      overrides and confirm `januslens config --path` reports the same location from unrelated
      directories.
- [x] **2.1.2** Create missing settings with the
      [documented defaults](DEVELOPMENT.md#configuration-lifecycle) on first use and when practical
      during global installation. Preserve existing files on repeated runs and upgrades. Report
      initialization failures on stderr.
- [x] **2.1.3** Read and
      [validate settings](DEVELOPMENT.md#reading-and-validating-settings-implemented). Distinguish
      missing, unreadable and malformed files. Report all invalid properties together. Apply
      defaults and deduplicate identical paths in memory. Preserve unknown properties and leave the
      file unchanged. Keep `januslens config --path` usable with invalid settings.

**Manual verification of 2.1.1 and 2.1.2 passed on Linux.** The maintainer confirmed that the
globally linked CLI initialized the configuration, printed the expected file path and displayed help
and the package version. Native Windows and macOS verification remains pending.

**Verification of 2.1.3 passed on Linux.** Isolated tests confirmed that reads preserved file
contents and modification times. The compiled reader reported denied access, and the linked CLI
printed the path for both malformed JSON and invalid settings.

### 2.2 Configuration writes

- [x] **2.2.1**
      [Replace settings atomically](DEVELOPMENT.md#atomic-configuration-writes-implemented).
      Validate before writing, preserve unknown properties and skip unchanged settings. Verify
      temporary file cleanup and preservation of the original on write and replacement failures.

**Verification of 2.2.1 passed on Linux.** Isolated tests checked complete replacements and POSIX
permissions. Simulated write, flush and rename failures preserved the original file. Native Windows
and macOS verification remains pending.

**2.2.2 — Deferred.** Revisit interprocess locking and conflict detection only if actual usage
demonstrates a need. The initial release accepts last-write-wins for simultaneous changes. Future
operations follow the
[configuration update policy](DEVELOPMENT.md#configuration-changes-in-the-initial-release) by
reading the latest settings immediately before applying changes, validating the result and saving
through `writeConfig`.

### 2.3 CLI dispatch, help and version

- [x] **2.3.1** Dispatch named commands. Reject unknown commands, flag aliases, invalid operands and
      extra arguments with usage diagnostics on stderr and exit code 2.
- [x] **2.3.2** Show the same grouped menu for `januslens` and `januslens help`. Verify
      `help <command>` describes each command without invoking it.
- [x] **2.3.3** Print the package version with `januslens version` from any directory.
- [x] **2.3.4** Recognize valid planned commands, including both log selection forms. Report
      unavailable operations on stderr with exit code 1 without performing those operations.
- [x] **2.3.5** Compare source and compiled output streams and exit codes for success, unavailable
      commands and invalid input.
- [x] **2.3.6** Show the saved file with `config` and its absolute path with `config --path`. Verify
      both work with malformed JSON and preserve the file.
- [x] **2.3.7** Save `--host` and `--port` independently or together through one atomic update. Test
      invalid arguments, unchanged values and preservation of unrelated settings.

### 2.4 Repository tracking

- [x] **2.4.1** Resolve the current directory and relative or absolute file and directory paths to
      Git working-tree roots. Test nested paths, spaces, invalid paths and non-Git directories.
- [x] **2.4.2** Implement `track` with the server stopped. Verify equivalent paths produce one entry
      per root.
- [x] **2.4.3** Exercise `untrack` with and without a path while the server is stopped. Remove
      unavailable roots by saved path and verify only the configuration changes.
- [x] **2.4.4** Show names and absolute paths with `list`, including unavailable roots. Test empty
      and populated lists without a server. Exercise each command through source and compiled entry
      points.

**Linux verification passed.** The source and compiled CLIs used isolated settings and disposable
working trees with native Git discovery. Tests covered path aliases, same-named roots, repeat
operations without writes, missing Git and removal of unavailable roots by saved path.

**Manual Linux verification of 2.4.1–2.4.4 passed.** The maintainer confirmed discovery from the
current directory, relative paths and nested directories. Tracking prevented duplicates and reported
nonexistent paths. The maintainer tracked, listed and untracked multiple repositories and confirmed
that unrelated configuration settings were preserved.

## Phase 3 — Git integration

### 3.1 Read-only Git execution

- [x] **3.1.1** Invoke native Git with separate arguments and machine-readable output. Preserve
      unusual filenames, including newlines and leading dashes.
- [x] **3.1.2** Verify inspection leaves files, the index and history unchanged. Test that
      repository code and repository-controlled helpers cannot run.

**Linux verification of 3.1.2 passed.** The [inspection tests](tests/git-inspection.test.ts) compare
the working tree and Git metadata before and after discovery, status, directory and source reads,
all three diff modes and checkpoint baseline checks. The index, `HEAD`, branch refs and commit
objects stayed unchanged. Neither the sample code nor the configured filters, filesystem monitor,
index hook, external diff driver or text conversion helper ran.

### 3.2 Repository identity and status

- [x] **3.2.1** Distinguish multiple disposable working trees, including same-named roots. Report
      name, path, branch and `HEAD`, including detached and unborn cases.
- [x] **3.2.2** Report staged, unstaged and untracked changes. Test mixed staging, additions,
      modifications, deletions, renames and conflicts.
- [x] **3.2.3** Pair exact, unambiguous unstaged moves and renames in status and working
      comparisons. Keep ambiguous matches separate and preserve the Git index.

The [status API](DEVELOPMENT.md#repository-status-api-implemented) uses native Git on demand.
Loopback tests cover disposable unborn repositories, unusual paths, ignore rules, changing
configuration and unavailable roots. Porcelain fixtures cover detached HEAD, mixed changes, renames
and conflicts. A Linux check of both compiled endpoints confirmed that `HEAD`, the index, Git status
and working files stayed unchanged.

**Manual verification of 3.2.1 and 3.2.2 passed.** The maintainer confirmed that the listing and
status endpoints reported the correct JanusLens repository identity, absolute path, availability and
branch. The status response matched `git status --short --branch` in the JanusLens working tree for
all 11 changed files, including 8 unstaged modifications and 3 untracked files.

### 3.3 File tree and content

- [x] **3.3.1.1** Browse one directory at a time, including hidden and Git-ignored entries. Decorate
      the hierarchy with Git status and retain deleted paths.
- [x] **3.3.1.2** Retrieve complete files. Distinguish empty, missing and binary content.
- [x] **3.3.2.1** Verify ignored entries stay accessible in listings. Exclude Git metadata,
      traversal and indirect escapes through links.
- [x] **3.3.2.2** Apply and verify the same containment and metadata rules for file reads.

### 3.4 History and comparisons

- [x] **3.4.1** Compare the working tree with `HEAD`, the working tree with the index, and the index
      with `HEAD`. Include eligible untracked files in the full working-tree view.
- [x] **3.4.2.1** Retrieve [paginated commit history](DEVELOPMENT.md#commit-history-api-implemented)
      from the current `HEAD`. Verify page boundaries, empty history, changes to `HEAD` between
      requests and read-only inspection.
- [x] **3.4.2.2** List
      [files changed by a selected commit](DEVELOPMENT.md#files-changed-by-a-commit), including
      renames and per-file counts where meaningful. Compare merges against their first parent. Show
      root commits as additions and report missing parents explicitly.
- [x] **3.4.2.3** Retrieve
      [historical file versions](DEVELOPMENT.md#historical-file-comparisons-implemented) for the
      latest commit, a selected commit or two chosen commits. Verify comparison direction,
      additions, deletions, renames, binary files and size limits.
- [x] **3.4.3** Verify meaningful per-file counts, one-sided changes and both paths for renames.
      Avoid text diffs and invented line counts for binary files.

## Phase 4 — Server lifecycle, Express, repository monitoring and diagnostics

### 4.1 Server startup and assets

- [x] **4.1.1** Start the
      [foreground Express server](DEVELOPMENT.md#foreground-development-server-implemented) from
      persisted settings outside a repository. Verify the default bind parameters, local status page
      and logo, invalid configuration, occupied port failure without fallback and programmatic
      shutdown.
- [x] **4.1.2** Serve compiled browser assets independently of the working directory.

**Verification of 4.1.1 passed on Linux.** Tests intercepted the default `0.0.0.0:9448` bind and
used real loopback listeners for HTTP requests, port conflicts and shutdown. The compiled server ran
outside the checkout. For 4.1.2 Chromium loaded the compiled viewer, CSS and logo with the server
started outside the checkout. See [4.6](#46-background-server-control) for lifecycle commands.

### 4.2 HTTP access and request validation

- [x] **4.2.1** Expose repository listing, Git status queries,
      [directory listings](DEVELOPMENT.md#directory-listings-implemented) and
      [file reads](DEVELOPMENT.md#file-retrieval-implemented) over HTTP. Reject invalid input,
      unconfigured roots, traversal and Git metadata access. Ignored files are intentionally
      readable. The [comparison endpoint](DEVELOPMENT.md#git-comparisons-implemented) supports
      uncommitted changes. See 3.4.2.1–3.4.2.3 for history, changed files and historical diffs.
- [x] **4.2.2** Test the agreed host and origin policy against legitimate LAN requests,
      inappropriate cross-origin requests and DNS rebinding for HTTP and WebSocket handshakes.

### 4.3 Live configuration

Change listener settings and tracked roots only on the host through the CLI or configuration file.
The HTTP API and WebSockets grant no authority to change what the host shares.

- [x] **4.3.1.1** Read the [effective saved settings](DEVELOPMENT.md#configuration-api) through
      `GET /api/config`. Verify defaults, deduplication, private field exclusion, editor
      replacements and missing or invalid files. Reads must leave the file untouched.
- [x] **4.3.2** Apply tracking changes immediately to repository access, watchers and subscriptions.
      Verify removed repositories stop serving content.
- [x] **4.3.3** Report per-instance differences between saved and active host, port and protocol
      through `GET /api/status` and `januslens status`. Verify temporary HTTP overrides,
      tracking-only edits, invalid settings, reverts and restarts.

**Linux verification of 4.3.1.1 passed.** Isolated HTTP and HTTPS tests covered the four public
settings, editor replacements, read failures and recovery. The compiled server returned the latest
CLI changes on the original listener without modifying the saved file.

**Linux verification of 4.3.3 passed.** The compiled CLI reported pending changes and invalid
settings on an isolated HTTP listener. A normal HTTPS restart cleared the override and notice. Tests
covered multiple instances, tracking-only edits, reverting settings and rejected HTTP writes.

### 4.4 Repository monitoring

- [x] **4.4.1** Use Chokidar to detect working-tree saves, replacements and deletions, plus staging,
      commits and branch changes.
- [x] **4.4.2** Verify event bursts are debounced before Git queries and browser notifications.

### 4.5 WebSocket subscriptions and recovery

- [x] **4.5.1** Test independent subscriptions and reject invalid requests. Notify only clients
      subscribed to the affected repository.
- [x] **4.5.2** Detect lost connections and verify clients can resubscribe and retrieve full state
      after missing changes.

Linux tests used disposable repositories to exercise ignored and ordinary edits, file and directory
changes, staging, commits and a branch switch without file edits. Tests also covered simultaneous
subscribers, malformed and replaced settings, removal and recovery of a root, rejected requests and
shutdown. See [live monitoring](DEVELOPMENT.md#live-monitoring-and-continuity).

### 4.6 Background server control

Follow the [lifecycle contract](DEVELOPMENT.md#background-server-lifecycle) without an external
process manager.

- [x] **4.6.1** Discover server processes and listening ports through the OS. Report every instance
      with `status`, including absent or unresponsive HTTP listeners.
- [x] **4.6.2** Confirm detached startup over temporary IPC. Support simultaneous servers on
      different ports. Check `/api/status` on conflicts and report unrelated occupied ports.
- [x] **4.6.3** Send SIGTERM to all matching servers, excluding the CLI. Wait for exit, handle
      repeated stops and report permission errors or timeouts.
- [x] **4.6.4** Restart only after all selected processes exit. Start one server with current
      settings and propagate failures.

**Linux verification passed.** The compiled CLI started IPv4 and IPv6 servers on separate ports,
reported both, restarted them as one and handled repeated stops. Process discovery was restricted to
the test PIDs. Tests cover foreground shutdown, unavailable endpoints, permission failures and
timeouts.

**Manual Linux verification of 4.6.1–4.6.4 passed.** The maintainer discovered and stopped a legacy
instance, confirmed detached startup and detected a duplicate start on the same port. `status` found
both servers on ports 9448 and 9000 independently of the saved port and retrieved their status
through Express. `restart` used the current configuration and consolidated both servers into one.
The maintainer used `pgrep` to identify the processes and confirmed that `stop` left none running,
then restored the configured port to 9448.

Native macOS, Windows and SSH disconnect verification remain in 8.3.3.

### 4.7 In-memory server diagnostics

- [x] **4.7.1** Build the [circular buffer](DEVELOPMENT.md#circular-log-buffer-implemented) without
      a logging dependency. Test UTC timestamps, severity, UTF-8 byte accounting, explicit
      truncation of oversized entries and oldest-first eviction at 1,000 entries or 1 MiB, whichever
      comes first.
- [x] **4.7.2** Record startup, configuration changes, repository availability and operational
      failures using `INFO`, `WARN` and `ERROR`. Exclude routine filesystem activity, Git refreshes,
      HTTP requests, WebSocket messages, source, file contents, credentials and review checkpoints.
- [x] **4.7.3** Report the first error, suppress identical repeats for 30 seconds and summarize
      suppressed occurrences. Test bursts, independent errors and recovery.
- [x] **4.7.4** Verify shutdown and restart discard history. Confirm no automatic log files,
      rotation or logging settings are introduced.

**Linux verification of 4.7.1 passed.** The [buffer tests](tests/log-buffer.test.ts) cover
independent histories, chronological snapshots across repeated wraparound, both retention limits and
truncation at a multibyte character boundary.

**Linux verification of 4.7.2 and 4.7.4 passed.** The [server tests](tests/monitor.test.ts) cover
configuration changes and recovery, repository availability, simulated listener and watcher
failures, Git errors and quiet routine activity. Two simultaneous servers retained independent
histories. Closing one cleared its buffer and restarting on the same port produced only a fresh
startup entry. The test found no new files or changes to the saved configuration.

**Linux verification of 4.7.3 passed.** The [buffer tests](tests/log-buffer.test.ts) cover bursts,
independent 30-second windows, recovery, capacity limits and cancellation on shutdown. The
[server tests](tests/monitor.test.ts) confirm that repeated Git failures still reach each HTTP
caller while only the first error appears immediately in the log.

### 4.8 CLI diagnostics

Use the application listener for Express log retrieval and WebSocket monitoring.

- [x] **4.8.1.1** Serve the most recent requested entries or all retained entries in chronological
      order at `GET /api/logs`. Test empty history, invalid requests, counts exceeding retention and
      the existing host and origin checks.
- [x] **4.8.1.2** Implement `logs`, `logs <count>` and `logs all`. Test the default of 20 entries,
      the configured port and `--port` override, HTTP and HTTPS, unavailable servers and
      redirection.
- [x] **4.8.2** Stream new messages to simultaneous `monitor` clients over WebSockets. Test port
      selection, piping and redirection, keeping diagnostics on stderr.
- [x] **4.8.3** Verify Ctrl+C disconnects only the interrupted client. Confirm the server and a
      second monitor continue running. Report unexpected disconnection and exit with code 1.

**Linux verification of 4.8.1.1 passed.** The [server tests](tests/server.test.ts) cover empty and
full histories, invalid requests, Host and Origin checks and verified HTTPS. With 25 entries, the
compiled HTTP server returned the latest 20 by default, the latest five for `?count=5` and all 25
for `?count=all`. Repeated reads left the history unchanged.

**Linux verification of 4.8.1.2 passed.** The [CLI tests](tests/logs.test.ts) cover recent and
complete snapshots, empty history, HTTP overrides, verified HTTPS, certificate failures, unavailable
listeners and invalid responses. The compiled CLI retrieved 20 of 25 entries by default, selected
another port without modifying settings and passed shell redirection and piping checks.

**Linux verification of 4.8.2 and 4.8.3 passed.** The [CLI tests](tests/logs.test.ts) cover WS,
verified WSS, port selection, unsafe messages and unexpected shutdown. The
[subscription tests](tests/monitor.test.ts) verify isolation from browser notices. Two compiled
monitors stayed connected through two heartbeat intervals. Piping through `tee` preserved the
output. Sending SIGINT to one client left the other receiving entries and the server responsive.

### 4.9 Native HTTPS and certificate management

- [x] **4.9.1** Default `secure` to `true`, validate booleans and save `config --secure` alone or
      with host and port. Verify existing files inherit the default without a rewrite and tracking
      preserves explicit `false`.
- [x] **4.9.2**
      [Generate a JanusLens CA and server certificates in memory](DEVELOPMENT.md#local-certificate-generation-implemented-in-memory).
      Verify signatures, key pairs, validity, extensions and local DNS and IP names. Test a loopback
      TLS handshake with matching and mismatched hostnames.
- [x] **4.9.3**
      [Initialize and protect certificate files](DEVELOPMENT.md#certificate-storage-and-initialization)
      during global installation. Verify reuse, incomplete sets, concurrent initialization, rollback
      and exclusion from repository inspection. Native Windows ACL and macOS verification remain in
      phase 8.
- [x] **4.9.4** [Regenerate certificates](DEVELOPMENT.md#certificate-regeneration) with
      `config --recert` and `config --recert-ca`. Verify CA preservation, interactive confirmation,
      cancellation and rollback without restarting running servers.
- [x] **4.9.5** [Inspect HTTP and HTTPS listeners](DEVELOPMENT.md#discovery-and-status-implemented)
      for status and duplicate detection. Verify mixed listeners, unrelated services, timeouts and
      missing or replaced CA certificates using isolated fixtures.
- [x] **4.9.6** Serve Express and WebSockets over one
      [native HTTPS listener](DEVELOPMENT.md#foreground-development-server-implemented) through
      programmatic startup. Verify certificate reuse, TLS failures, origin checks, live WSS
      notifications and shutdown.
- [x] **4.9.7** Activate HTTPS by default for foreground and detached servers. Honor `secure` and
      verify temporary `start --insecure` and `restart --insecure` overrides leave saved settings
      intact. Check mixed listeners, duplicate starts and certificate failures.

### 4.10 Device trust

- [x] **4.10.1** Run the [foreground trust server](DEVELOPMENT.md#device-trust-server-implemented)
      with `januslens trust` or `januslens trust --port <port>`. Verify the public CA download,
      terminal fingerprint, restricted routes, bind failures and independent shutdown.
- [x] **4.10.2** Verify the downloaded public CA certificate. On Linux, the maintainer downloaded
      `/ca.crt` with curl and used OpenSSL to confirm that its SHA-256 fingerprint matched the
      output of `januslens trust` exactly. Separately, the maintainer verified CA installation on
      Android and a secure connection after restarting the web browser.
- [x] **4.10.3** Identify the issuing machine in new CA and server certificate names, the trust
      command, setup page and download filename. Preserve existing certificates and trust. The
      maintainer verified the hostname in Android certificate settings and restored access through
      the existing PWA after installing the new CA.

### 4.11 Progressive Web App

- [x] **4.11.1** Serve the [manifest and icons](DEVELOPMENT.md#pwa-installation-implemented) over
      HTTPS. Verify installability, standalone launch and responsive portrait and landscape views.
- [x] **4.11.2** Cache only the offline screen. Verify manual and automatic reconnection, fresh
      workspace assets after a server update and normal HTTP operation.
- [x] **4.11.3** Verify existing preferences, review checkpoints and live notifications in an
      installed workspace using an isolated desktop browser profile.
- [x] **4.11.4** Distinguish installed workspaces by machine hostname in the full app name and short
      home screen label. Preserve the app identity, launch URL and icons. The maintainer confirmed
      the hostname appeared under the existing icon after reinstalling the PWA on Android.

Desktop Chromium verification used a temporary CA and browser profile. The maintainer verified
installation on a physical Android device, standalone display over trusted HTTPS, the offline home
screen, manual and automatic reconnection and recovery after a server restart. Storage behavior on
other platforms remains part of cross-platform validation.

## Phase 5 — Mobile-first user interface

### 5.1 Layout and repository navigation

- [x] **5.1.1** Verify the dark-only interface on narrow and wide screens. Check contrast,
      typography and touch targets.
- [x] **5.1.2.1** Switch repositories and inspect the status overview and changed files. Reject late
      responses from a previously selected repository.
- [x] **5.1.2.2** Navigate Explorer and Changes, select files and restore browser preferences.
      Verify the resizable desktop sidebar and dismissible mobile drawer.
- [x] **5.1.2.3.1** Add a History sidebar tab with paginated commits. Handle empty repositories,
      loading, errors and refreshed history without mixing repositories.
- [x] **5.1.2.3.2** Show the selected commit's details and changed files. Verify navigation back to
      the same position in the history list.
- [x] **5.1.2.3.3** Open historical file comparisons in the existing diff viewer. Clearly identify
      the base and target and preserve the active document during live changes.
- [x] **5.1.2.3.4** Choose two commits independently and compare their changed files. Verify
      comparison direction and navigation between comparisons.
- [x] **5.1.2.4** Identify unchanged moves in Changes and remember the optional filter. Review moved
      text files from Source or Diff. Verify that later edits reappear and stay unreviewed.

The [status viewer](DEVELOPMENT.md#repository-status-viewer-implemented) supports repository
switching, saved selection, manual refresh, summary counts and changed files. Chromium checks on
Linux covered widths from 320 to 1366 CSS pixels, long paths and mixed changes. Simulated responses
covered late requests, unavailable roots, empty and clean states and API errors.

**Manual mobile verification of the initial status viewer passed.** The maintainer confirmed
repository selection and refresh after tracking additional repositories.

Linux Chromium checks of the [sidebar](DEVELOPMENT.md#sidebar-navigation-implemented) covered
desktop resizing and collapse, mobile dismissal, file selection in both modes, preserved scroll
position and restored preferences. The maintainer manually verified and approved the Explorer
layout, appearance and navigation on mobile.

Linux Chromium checks covered History pagination, drawer behavior and saved tab selection. A real
commit refreshed the list without replacing the open document. Simulated responses covered retries,
expired cursors, untrusted text and late results after switching repositories.

The maintainer confirmed that all 44 JanusLens commits appeared in History on mobile.

Linux Chromium checks verified root commit details, line counts and returning to the same scroll
position and focused commit across loaded pages. A new commit left the selected details and open
document intact. Simulated mobile responses covered merge parents, renames, unavailable counts,
empty changes, untrusted text, retries and late results after Back.

Linux Chromium checks of historical diffs covered mobile and desktop layouts, root commits, renames,
deletions, empty, binary and oversized files, and late responses. A new commit and a manual refresh
preserved the selected comparison. Returning to Explorer restored checkpoint comparisons. Unified
and side-by-side views shared expanded context.

Disposable Git repositories verified net changes in both directions, including reversed renames,
restored content and equal revisions. Linux Chromium checks covered choosing across pages, swapping,
replacing either commit, canceling, discarding late file lists and refreshing an open two-commit
diff.

Chromium checks of the compact workspace covered 280–1800 CSS pixels, including tablet widths. They
verified both drawers, focus and dismissal, repository switching, long breadcrumbs, toolbar
overflow, review actions, manual refresh and diff controls. The Settings drawer keeps browser
preferences and repository selection separate from the read-only server information dialog.

The repository and diff comparison menus use the same scrollable list with a checkmark for the
current selection. Chromium checks covered narrow screens, long paths, unavailable roots, keyboard
navigation, switching repositories and all four comparisons.

### 5.2 Source viewer and preferences

- [x] **5.2.1** Show syntax-highlighted source with line numbers. Verify copying selected code and
      whole files preserves the source.
- [x] **5.2.2** Adjust font size and wrapping. Verify localStorage restores preferences after
      reload.
- [x] **5.2.3** Fit supported images to the viewer. Verify SVG preview, source switching and review
      without executing repository markup.

Linux Chromium checks of the [source viewer](DEVELOPMENT.md#source-viewer-implemented) covered
mobile and desktop viewports, independent scrolling, wrapped line numbering, indentation and blank
lines, selection and whole-file copy, saved preferences and refresh with an expanded folder. Delayed
file responses were discarded after file and repository switches. HTML fixtures stayed inert in both
highlighted and plain-text views.

**Manual mobile verification passed.** The maintainer verified highlighting, line numbers, wrapping,
file selection and repository switching and approved the source viewer.

### 5.3 Diff viewer

- [x] **5.3.1.1** Select working-tree, unstaged and staged comparisons. Read unified diffs with
      syntax highlighting, changed words, addition and deletion counts and three lines of context.
- [x] **5.3.1.2.1** Add compact previous and next buttons to the working-file toolbar in Source,
      Rendered and Diff. Follow Changes order without wrapping. Keep the selected Git comparison and
      verify mobile and desktop navigation without reopening the sidebar.
- [x] **5.3.1.2.2** Respect Hide reviewed files and Hide unchanged moves. Keep navigation usable
      when a review hides the current row. Recalculate destinations after live changes without
      advancing automatically or replacing the displayed document.
- [x] **5.3.1.2.3** Navigate the changed files of a single commit or two selected commits. Keep the
      displayed comparison pinned and preserve the working-file selection and checkpoints.
- [x] **5.3.2** Expand unchanged sections and compare the unified and desktop side-by-side views for
      consistent content and line numbers.

Linux Chromium checks of the [diff viewer](DEVELOPMENT.md#diff-viewer-implemented) covered 320–1366
px viewports, line wrapping, horizontal scrolling, both layouts, context expansion, manual refresh,
sidebar scroll retention and delayed responses during navigation.

Linux Chromium checks of changed-file navigation covered Source, Rendered and Diff, both ends of the
list, rapid selections and retaining the unstaged comparison. Touch emulation covered toolbar layout
at widths from 280 to 1800 CSS pixels.

Chromium checks covered skipping consecutive reviewed files in both directions, combining filters,
reviewing a checkpoint-only change, hiding the arrows when no destinations remain and restoring
navigation after a live edit without replacing the open document.

Linux Chromium checks covered historical navigation on mobile and desktop, including root commits,
reversed comparisons, single-file lists and delayed responses. The open comparison retained its file
order across sidebar changes, live commits and refresh. Working-file selection and checkpoints were
preserved.

### 5.4 Live reading and recovery

- [x] **5.4.1** Announce newer versions without changing the active diff or scroll position. Verify
      intentional refresh loads the new version.
- [x] **5.4.2** Simulate mobile background suspension. Show connection status, reconnect,
      resubscribe and refresh full repository state while preserving the reader's place.
- [x] **5.4.3** Keep the displayed document during a disconnect. If a file cannot load offline,
      retry only the latest selection on reconnect and preserve checkpoint comparisons.

Chromium checks with two browser profiles at mobile and desktop widths verified that live updates
preserve the displayed source, Markdown and diffs. Reviewing an older version left newer changes
visible. Tests covered checkpoint cleanup, sidebar scrolling, intentional refresh, a server restart
and simulated page suspension.

**Physical mobile verification passed.** The maintainer confirmed the following workflows against
the Linux server.

- New files appeared automatically. Ignored file edits and directory creation and deletion updated
  the workspace.
- External edits left the active document in place and showed **New changes available**.
- Edits invalidated Reviewed status and enabled incremental comparisons against the checkpoint.
- Staging, unstaging and commits appeared automatically. Matching commits cleared checkpoints.
- Tracking and untracking repositories updated the selector while the server was running.
- The browser reconnected over WebSocket automatically after the server restarted.

Broader browser and platform coverage remains in Phase 8.

### 5.5 Read-only server information

- [x] **5.5.1** Turn the version label in Settings into a button that opens a read-only server
      information dialog. Show version, connection state, uptime, repository count, active and saved
      protocol, listening address and port, and temporary HTTP overrides. When a restart is needed,
      show an amber indicator on the button and the affected values in the dialog. Keep changes to
      settings, repository tracking and restarts on the host.
- [x] **5.5.2** Refresh on opening, host configuration notifications and reconnection without
      polling. Handle unavailable settings and verify dismissal by close button, outside tap and
      Escape returns to Settings. Preserve repository selection and browser preferences.

Linux Chromium checks covered mobile and desktop widths, live configuration edits, temporary HTTP
overrides, invalid settings, reconnection and late responses. Uptime advanced locally without
polling, paused offline and resynced with a simulated restart. Close, outside tap and Escape
returned focus to Settings. The selected repository, open document and font preference were
preserved.

## Phase 6 — Review checkpoints and review status

Use the [review examples](DEVELOPMENT.md#acceptance-example) to test the following outcomes.

### 6.1 Browser storage and identity

- [x] **6.1.1** Key checkpoints by stable repository identity and file path. Verify isolation across
      repositories and devices.
- [x] **6.1.2** Store reconstructable content, content identifier, Git baseline and timestamp in
      IndexedDB. Recover uncommitted and untracked versions after reload and browser restart.
- [x] **6.1.3** Exercise storage failures. Verify a failed save never reports a successful review.

### 6.2 Reviewing a displayed version

- [x] **6.2.1** Display B, let disk advance to C, then mark the file reviewed. Verify the checkpoint
      contains B and refresh compares B with C.
- [x] **6.2.2** Review the displayed C to replace B. Clear the checkpoint manually and verify
      comparison returns to `HEAD`.
- [ ] **6.2.3** Mark all displayed versions reviewed. Confirm unseen files and newer background
      versions remain unreviewed.

### 6.3 Review indicators and filtering

- [x] **6.3.1** Show Unreviewed, Reviewed and Changed since review independently of Git status.
- [x] **6.3.2** Hide reviewed files. Verify a new edit invalidates Reviewed and brings the file back
      into view.

### 6.4 Checkpoints after commits

- [x] **6.4.1** Clear a checkpoint when the commit records the exact reviewed version. Verify newer
      working-tree edits remain visible.
- [x] **6.4.2** Keep the checkpoint after unrelated commits, differing content or inconclusive
      comparisons. Verify unreviewed differences remain accessible on a clean working tree.

Linux Chromium checks of [browser checkpoints](DEVELOPMENT.md#browser-checkpoints-implemented)
covered 320, 390 and 1366 px viewports, staged and working versions, filtering, rollback, denied
storage, delayed responses, separate profiles and repositories, and browser and server restarts.
Disposable Git repositories covered matching, unrelated and differing commits. The
[physical mobile checks](#54-live-reading-and-recovery) also verified checkpoint invalidation,
incremental comparisons and cleanup after a matching commit. Bulk review remains open in 6.2.3.

## Phase 7 — Markdown rendering, annotations and review tools

### 7.1 Markdown views

- [x] **7.1.1** Parse Markdown with Marked and sanitize with DOMPurify before display. Verify
      hostile markup and links cannot execute JavaScript.
- [x] **7.1.2.1** Switch between Source and Rendered without fetching the file again. Remember the
      preference, highlight labeled fences and copy the original Markdown from either view.
- [x] **7.1.2.2** Compare Markdown source in Diff without changing the Source or Rendered
      preference.
- [x] **7.1.2.3** Preserve the reviewed version and review state across all three presentations.

### 7.2 Markdown resources

- [x] **7.2.1** Verify embedded content cannot automatically load external resources by default,
      including indirect requests.
- [x] **7.2.2** Resolve supported local resources within the tracked root. Test missing files,
      ignored paths, Git metadata and attempts to escape the repository.

Linux Chromium checks of the [Markdown viewer](DEVELOPMENT.md#markdown-implemented) covered 320, 390
and 1366 CSS pixel viewports, wide tables and code, local links and images, blocked requests,
malicious markup, refresh, preference restoration and copying the original line endings.

### 7.3 Personal annotations

- [ ] **7.3.1** Save and retrieve basic file notes in IndexedDB. Verify persistence after reload.
- [ ] **7.3.2** Confirm notes remain isolated by repository, file and reviewing browser.

## Phase 8 — Cross-platform validation, integration testing and npm release preparation

### 8.1 Platform and browser coverage

- [ ] **8.1.1** Run the complete suite on Linux, Windows and macOS. Record tested versions, results
      and limitations.
- [ ] **8.1.2** Exercise the review workflow in representative mobile and desktop browsers. Document
      remaining coverage gaps.

### 8.2 Package and installation checks

- [ ] **8.2.1** Inspect the built package for the executable, required assets, private files and
      unintended data.
- [ ] **8.2.2** Test isolated global installation and temporary `npx` execution. Verify bare help
      and `januslens start` outside a checkout, asset delivery and occupied-port handling.
- [ ] **8.2.3** Verify upgrades preserve existing user configuration.

### 8.3 End-to-end review

- [ ] **8.3.1** Follow a disposable repository edit through notification, intentional refresh,
      checkpoint comparison and cleanup after a matching commit.
- [ ] **8.3.2** Repeat with an interrupted connection and a settings change while disconnected.
      Confirm reconnection reflects the saved settings and preserves personal review state.
- [ ] **8.3.3** Verify detached operation on Linux, Windows and macOS after terminal closure and SSH
      disconnection. Exercise `status`, `restart` and `stop` from a fresh session.

### 8.4 Release candidate review

- [ ] **8.4.1** Reconcile the README with verified behavior and document the release checks.
- [ ] **8.4.2** Review the release candidate and outstanding limitations. Publishing requires
      separate approval.

## Future candidates

The [possible extensions](DEVELOPMENT.md#beyond-the-initial-release) are outside these completion
criteria. They require separate decisions before scheduling or implementation.

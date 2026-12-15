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
7. Explain network exposure and leave control of access to the operator.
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
| Express over HTTP                          | Serve compiled assets, retrieve files, answer Git queries and read or update application configuration.                 |
| Node.js `ws` and native browser WebSockets | Carry repository subscriptions, notifications and connection health signals. Support CLI log streaming over WebSockets. |
| Vanilla TypeScript and plain CSS           | Implement the mobile-first interface, navigation and review controls.                                                   |
| Highlight.js, Marked and DOMPurify         | Highlight source, parse Markdown and sanitize rendered HTML before display.                                             |
| npm, Jest, ESLint and Prettier             | Manage dependencies and distribution, test behavior, enforce coding standards and format sources and documentation.     |

Keep ordinary queries and writes on HTTP. A live notification tells the browser that an earlier
result may be stale. It must never cause an automatic review action. Use local assets and avoid
CDNs, telemetry and unnecessary external requests. Do not introduce React, Vue, Angular, Socket.IO,
Docker, a database server or an authentication framework.

| Data                                       | Owner and persistence                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Source, index and commits                  | Git and the working tree remain authoritative. The initial release observes them without intentionally modifying them.   |
| Listening address, port and tracked roots  | One JSON file per operating-system user running JanusLens, shared by that user's CLI and server.                         |
| Reviewed versions and personal annotations | IndexedDB in the reviewing browser, isolated by repository and file. No server-side account, storage or synchronization. |
| Presentation preferences                   | Browser localStorage, independent of server configuration.                                                               |
| Server log history                         | Bounded circular buffer in server memory for the lifetime of one process.                                                |

The CLI supports command discovery, argument validation, version reporting, configuration display
and host and port updates. The configuration service initializes, reads, validates and atomically
replaces settings. Express serves a status page in the foreground or through detached `start`. Stop,
restart, status, browser editing, tracking, log storage and monitoring remain planned. Add the
remaining libraries only in the work items that use them.

## Installation and command line

Distribute the `januslens` npm package with the `januslens` executable. Support permanent
installation with `npm install -g januslens` and temporary execution with `npx januslens`. Both must
resolve the same per-user settings. The compiled program and its assets must work outside a source
checkout.

### Command contract

| Invocation                       | Behavior                                                                   | Availability |
| -------------------------------- | -------------------------------------------------------------------------- | ------------ |
| `januslens`                      | Display the main help menu.                                                | Implemented  |
| `januslens start`                | Start a detached server using persisted settings.                          | Implemented  |
| `januslens stop`                 | Shut down the running server gracefully.                                   | Planned      |
| `januslens restart`              | Stop and start the server.                                                 | Planned      |
| `januslens status`               | Report server state.                                                       | Planned      |
| `januslens track [path]`         | Add the containing Git working tree.                                       | Planned      |
| `januslens untrack [path]`       | Remove the containing working tree from configuration.                     | Planned      |
| `januslens list`                 | List configured repositories.                                              | Planned      |
| `januslens logs [count]`         | Show recent retained messages, defaulting to 20.                           | Planned      |
| `januslens logs all`             | Print the full retained buffer.                                            | Planned      |
| `januslens monitor`              | Stream new messages over WebSockets.                                       | Planned      |
| `januslens config`               | Print the saved configuration text verbatim.                               | Implemented  |
| `januslens config --path`        | Print only the absolute configuration file path and a newline.             | Implemented  |
| `januslens config --host <host>` | Save the listener IP address or hostname.                                  | Implemented  |
| `januslens config --port <port>` | Save the listener port.                                                    | Implemented  |
| `januslens version`              | Print the installed package version.                                       | Implemented  |
| `januslens help [command]`       | Display the main menu or describe one command, including planned commands. | Implemented  |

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
`./-project` for a name starting with a dash. Path existence and Git membership checks belong to the
future tracking implementation.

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

Accept `--host <host>` and `--port <port>` once each, individually or together in either order.
Require decimal digits for the port. Validate all arguments before submitting a single partial
update to `writeConfig`. Report whether the file changed. Reject unknown options, missing or invalid
values, repeated options and mixed display and update requests with exit code 2. Report failures
reading, validating or replacing the stored file with exit code 1. Repository tracking remains
separate from listener settings.

### Repository management (planned)

Without a path, `track` and `untrack` use the current directory. Resolve relative paths from the
caller's directory. Accept absolute paths and find the Git working-tree root even for nested files.
Store a root only once across equivalent path spellings. Handle platform path conventions and
spaces. Report invalid paths and paths outside a working tree with useful diagnostics. A failed
operation must leave existing settings intact. Tracking and untracking must work with the server
stopped. Untracking never modifies or deletes repository files.

## Foreground development server (implemented)

Run `npm run dev` from the checkout or `node dist/server.js` after building. Direct execution of
[the server module](src/server.ts) runs in the foreground until interrupted with Ctrl+C. Importing
it does not open a listener. Both launch modes check for an existing instance. The programmatic
`startServer` function leaves instance registration to its caller.

`startServer(file?)` initializes missing settings and reads the validated configuration before
binding Express to the configured host and port. The defaults are `0.0.0.0:9448`. The promise
resolves with the Node HTTP server after the `listening` event. Call `server.close()` to stop it.
The foreground entry point prints the bound address on readiness. Configuration, asset and binding
failures go to stderr with exit code 1. An occupied port fails without a retry.

`GET /` returns a dark status page with the package version. `GET /januslens.svg` serves the
existing logo. Both assets resolve relative to the module and are included in the npm package. These
two routes expose no configuration or repository data. The page indicates a successful request and
does not poll for changes. Restart the development server to pick up new settings.

## Background server lifecycle

Support Linux, Windows and macOS without an external process manager.

### Detached startup and identity (implemented)

[`januslens start`](src/cli/start.ts) uses Node's `fork` with a detached process, ignored terminal
streams and a private IPC channel for one startup report. It resolves the server relative to the CLI
module and runs it from the configuration directory. The CLI waits for the Express listener and
instance registration before printing the bound address and PID. It disconnects IPC and unreferences
the child so the server can outlive the terminal or SSH connection. Host policies that terminate all
processes at logout can still end the session's background work.

Startup errors go directly to stderr with exit code 1. If no report arrives within 15 seconds, the
CLI terminates only its own unconfirmed child. There is no persistent log. A registration failure
closes the HTTP listener. An occupied HTTP port never triggers a fallback port.

[Instance discovery](src/instance.ts) uses `runtime/instance.json` under the directory containing
`config.json`. The server publishes this separate record once by atomic replacement. It contains the
PID, a random per-launch UUID, the bound HTTP address and port, and a separate OS-assigned identity
port. On Unix, new runtime directories request mode `0700` and records `0600`.

The identity socket binds only to `127.0.0.1`. It sends a greeting with the live instance details
and closes. It accepts no commands. The CLI sends no data to a possibly stale port. A matching
greeting within one second identifies the running instance even if saved settings changed. Repeated
starts report that instance. When simultaneous launches compete for the same HTTP port, the losing
process rechecks identity before reporting a conflict. Stale records can remain after exit and are
replaced on successful startup. No process receives a signal based on a saved PID. There is no
management route on the HTTP listener.

### Remaining lifecycle commands (planned)

- `status` reports the current server state without changing it.
- `stop` requests graceful shutdown. Stopping an already stopped instance is harmless. `restart`
  completes shutdown before starting a fresh instance with saved settings.
- Confirm the identity of the JanusLens instance before shutdown or restart. A PID alone is
  insufficient. Stale runtime records and reused process IDs must never lead to termination of an
  unrelated process. When identity cannot be verified, report the uncertainty and leave that process
  alone.

## In-memory diagnostics (planned)

Keep one circular buffer in the running server. Retain at most **1,000 entries and 1 MiB (1,048,576
bytes)**. Evict oldest entries as needed to satisfy both limits. Discard all history on termination,
including restart. Use no dedicated logging dependency, automatic disk persistence, log files,
rotation or logging settings.

- Use `INFO`, `WARN` and `ERROR`. Deduplicate and rate-limit repetitive errors.
- Exclude routine filesystem events, Git status refreshes, HTTP requests and WebSocket messages.
  Never log source code, file contents or personal review checkpoints.
- `logs` prints the most recent 20 entries. `logs <count>` returns at most the requested number from
  the retained entries. `logs all` returns everything retained. Requests above the retained count
  simply return available entries.
- `monitor` follows new log messages over WebSockets. Allow multiple clients at once. Ctrl+C
  disconnects that client without interrupting the server or other monitors.
- Write log output to stdout so users can choose to save or pipe it. Keep CLI errors on stderr.
  Startup failures must reach the caller even when no buffer or monitoring connection exists.

```sh
januslens logs all > debug.log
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
    "tracked": []
}
```

### Reading and validating settings (implemented)

`readConfig` reads an existing JSON file. `parseConfig` accepts text and `validateConfig` accepts a
decoded JSON value. The latter two take a file path for diagnostics and perform no I/O. All three
return `config` with the effective settings and `unknownProperties` with the remaining JSON values.
Only the three known settings affect the application.

- Require a JSON object. Apply the initialization defaults to omitted properties in memory. Reject
  explicit `null` and values of the wrong type without coercion.
- Accept IPv4 and unbracketed IPv6 literals using Node's `isIP`. Check hostname labels using their
  ASCII representation, allowing a final dot. Labels contain 1 to 63 letters, digits or hyphens and
  start and end with a letter or digit. Limit the name to 253 characters excluding the final dot.
  Retain the original spelling.
- Require `port` to be an integer from 1 through 65535.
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

For each CLI or browser update, read the latest configuration from disk immediately before applying
the requested change. Validate the result and save the changed settings through `writeConfig`. For
example, `track` must add a root to the list just read from disk, even if a running server has an
older list in memory.

Atomic replacement keeps readers from seeing a partial application write on filesystems with atomic
rename semantics. **Simultaneous edits may be last-write-wins.** If two writers read the same file,
the later save can overwrite the earlier change without warning. The initial release accepts this
limitation because configuration changes are infrequent. Defer interprocess locking, lock timeouts,
abandoned lock recovery and external editor conflict detection until actual use demonstrates a need.

### Configuration editing and live updates (planned)

- `host` and `port` define the listener. `tracked` contains absolute paths to Git working-tree
  roots. Use the directory name as the normal display name. Two roots with the same name remain
  distinct.
- Support repository tracking commands, a browser configuration interface and direct JSON edits
  alongside the existing CLI host and port setters.
- Validate input from every source. Report validation and save failures to the caller.
- Watch the configuration while running, including replacements by an editor. Apply valid additions
  and removals immediately. Update available repositories, watchers and subscriptions, and stop
  serving removed roots. Report invalid external edits without overwriting the user's file.
- Host and port changes may require restart. Distinguish saved settings from the active listener
  when they differ. Changing the listening address must never automatically configure network
  access.

## Repository inspection

Support multiple tracked working trees. A reviewer can switch repositories without mixing their
files, live updates or personal state. Expose each repository's name, path, current branch, `HEAD`
commit, working-tree status, commit history, file tree and file contents.

Report staged, unstaged and untracked changes. Identify additions, modifications, deletions, renames
and merge conflicts. A path can have both staged and unstaged edits. Preserve both dimensions and
keep them separate from review status. Include per-file addition and deletion counts where
meaningful. Represent missing baselines and detached or unborn branches honestly.

Use native Git with machine-readable output where available. Preserve filename boundaries, including
whitespace, newlines, unusual characters and leading dashes. Prefer NUL-delimited path records where
supported. Respect Git ignore behavior for untracked content. Enforce the same access rules for tree
listings, direct reads, comparisons and local Markdown resources. See
[Trust and safety](#trust-and-safety).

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
commit or repository without `HEAD` must not crash the viewer. Parent selection for merge commits is
open.

Unified diffs are the primary mobile presentation. Offer an optional side-by-side view on larger
displays. Both views must agree on content, line numbers and expandable unchanged sections.

## Review checkpoints and annotations

A checkpoint is the exact version of one file that the reviewer accepted. Git can stay at the same
commit throughout many rounds of review. Keep the current checkpoint for each stable repository
identity and file path in IndexedDB. A display name alone cannot identify a repository.

Each checkpoint must contain the reviewed file contents or enough information to reconstruct them, a
content identifier, relevant Git baseline information and the review timestamp. A hash or a
reference to a mutable file alone is insufficient. Support uncommitted and untracked files. Preserve
review data through normal reloads and browser restarts. A second device has its own review state.

### What the reviewer accepts

Bind the review action to the underlying file version used to render the view. Preserve that version
while the reader expands context, switches presentations or receives updates. Store the underlying
content, independent of highlighting, wrapping, Markdown rendering or omitted diff context. Never
reread the latest disk contents to decide what the user just reviewed.

- **Mark reviewed** saves the displayed version. Reviewing a newer displayed version replaces the
  previous checkpoint. A failed save must not claim success.
- **Mark all displayed versions reviewed** applies the same rule to each version actually presented.
  A filename in a list, an undisplayed file or a newer version received in the background does not
  qualify. Never automatically accept unseen changes.
- **Clear checkpoint** removes the selected baseline and restores comparison with Git `HEAD`.
- **Annotate** records a basic personal note in IndexedDB for the relevant repository and file.
  Line-level anchoring and feedback export are outside this release.

### Review state and Git events

| Personal state       | Meaning                                                                            |
| -------------------- | ---------------------------------------------------------------------------------- |
| Unreviewed           | No applicable checkpoint exists for the file under review.                         |
| Reviewed             | The current version matches the saved reviewed content.                            |
| Changed since review | The current version differs. Keep the checkpoint available as the comparison base. |

Offer a filter that hides reviewed files. An edit invalidates the matching status and makes the file
eligible for review again, even if the user has kept the older diff open. A change notification
alone cannot establish content equality. Keep Git status visible independently of these states.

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

1. Monitor relevant working-tree and Git metadata changes for each tracked repository with Chokidar.
   Cover edits, saves by replacement, additions, removals, staging, commits and branch changes.
   Coalesce bursts before issuing Git queries or sending notifications.
2. Let clients subscribe to specific repositories over WebSockets. Signal changes for the subscribed
   repositories and keep events separate when switching. Retrieve fresh status, files or diffs over
   HTTP. Never apply a delayed response from a different repository to the active view.
3. Show connection health, detect lost connections and reconnect. Account for mobile browsers
   suspending a tab or its network connection. On reconnection, re-establish subscriptions and
   refresh full repository state, including changes missed while disconnected.
4. Keep the active diff and scroll position stable during background refreshes. Indicate when a
   newer version is available and let the user refresh intentionally. A recovered connection must
   never replace the version attached to a pending review action.

## Mobile review interface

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
| Configure           | Application configuration editor, tracked repository management and clear indication when a restart is needed                                     |

Keep presentation preferences in localStorage. Rendered text and copied source must remain faithful
to the file. A view change must never mark content reviewed.

### Markdown

The initial release must support switching among diff, raw source and rendered Markdown. Parse with
Marked and sanitize the resulting HTML with DOMPurify before display. Treat rendered output,
highlighted code, links and embedded content as untrusted. Prevent JavaScript execution and block
automatic external resource loads by default, including indirect requests from rendered markup.
Sanitization alone does not establish that a resource is safe to fetch.

Where local resources are supported, resolve them relative to the Markdown file within the same
tracked repository. Enforce containment, ignore rules and metadata exclusions on the resolved
target. A blocked or missing resource must never trigger an unrestricted filesystem or network
fetch.

## Trust and safety

**The initial release assumes a trusted local network.** The default `0.0.0.0:9448` binds all IPv4
interfaces. There is no authentication, account system or role-based authorization. Anyone who can
reach the server can inspect exposed repositories and modify application configuration, including
tracking additional repositories accessible to the server's operating-system user. A configured list
limits individual reads but cannot protect another repository from a client able to add it.

Make that exposure clear to operators. Users control network reachability and are responsible for
securing any external access. Never configure port forwarding, UPnP, tunnels or public exposure
automatically. Apply the following protections even on a trusted network.

- Validate HTTP requests, WebSocket handshakes, subscriptions and configuration input at runtime.
  Protect against inappropriate cross-origin requests and DNS rebinding. Check permitted hosts and
  origins for the relevant HTTP and WebSocket flows while allowing legitimate LAN access.
- Restrict inspection to currently configured roots. Validate tracking targets as Git working trees.
  Reject traversal, absolute path escapes and indirect escapes through links or equivalent platform
  mechanisms. Never expose arbitrary Git metadata or ignored secrets via the file browser or
  alternate content routes. Tracked source may itself contain sensitive information.
- Select supported Git operations in the application. Pass arguments directly to child processes
  without shell interpolation. Distinguish options, revisions and literal paths. Never accept an
  arbitrary command or execute repository code, hooks, external diff tools or other untrusted
  helpers during inspection.
- Treat filenames, commit messages, diffs, source, annotations and Markdown as data throughout the
  rendering pipeline. Keep private code and credentials out of external requests and diagnostics.
- Limit intentional server-side writes to application configuration and local instance metadata.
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
  exit codes from outside the checkout for help, version, unavailable commands and invalid input.
- Follow the flat ESLint rules and TSDoc requirements for functions, classes and methods. Warnings
  fail lint. Use Prettier for LF endings, four-space indentation, single quotes in TypeScript, no
  semicolons or trailing commas, and Markdown wrapping at 100 columns. Respect file-specific
  overrides.
- Test each behavior and its failure paths in the phase that introduces it. Use disposable
  repositories, synthetic data, isolated configuration and controlled connections. Tests must leave
  developer repositories, settings and credentials alone. Verify both source execution and compiled
  artifacts. A simulated disconnect or mocked platform does not establish physical device or OS
  compatibility.

| Check                  | Purpose                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `npm run format:check` | Check formatting, including public Markdown.                                         |
| `npm run lint`         | Enforce JavaScript, TypeScript, TSDoc, Jest and formatting rules with zero warnings. |
| `npm run typecheck`    | Check source and tests without emitting files.                                       |
| `npm test`             | Execute Jest and report coverage.                                                    |
| `npm run build`        | Compile production code and set executable permissions on the CLI.                   |

Use `npm run format` and `npm run lint:fix` for intentional automatic fixes. Keep building separate
from running services, deploying and publishing. Document actual test outcomes and gaps. The
[roadmap](ROADMAP.md) specifies the behavior to verify in each phase.

## Open decisions

Resolve consequential choices with the maintainer before implementing the affected behavior. Routine
implementation details can follow the conventions above.

- **Settings.** Decide what to do with a tracked root that disappears.
- **Process control.** Decide how to request and confirm graceful shutdown locally across platforms.
  The identity greeting is for discovery only. Define access to control and diagnostics separately
  from browser repository access.
- **Diagnostics.** Define entry formatting and byte accounting, handling of a single oversized
  message, error deduplication and rate limits, and monitor behavior on unexpected disconnection.
- **Git comparisons.** Define parent selection for merges, presentation of conflicts and missing
  baselines, handling of oversized or non-text files, and exact content comparison across
  line-ending conversions and Git filters.
- **Repository and file identity.** Define stable keys across worktrees, moves, renames, path reuse
  and branch changes. Determine how to recognize relevant commits after missed events or history
  changes.
- **Review semantics.** Specify checkpoint behavior for deletions, binaries and historical views,
  bulk eligibility for partially displayed files, note lifecycle, storage limits and quota failures.
  Preserve the displayed-version guarantee in every case.
- **Browser and protocol.** Select the browser build layout, asset packaging, diff computation, HTTP
  and WebSocket contracts, debounce and reconnect timing, and the host and origin policy for
  legitimate LAN names. Account for browser storage being scoped to the origin when the URL changes.
- **Release.** Set supported Git and browser versions, cross-platform validation targets and the
  build-before-pack workflow.

## Beyond the initial release

Potential extensions include line-level review annotations, consolidated feedback export for coding
agents, long-term checkpoint history, commit graph visualization, file search, repository-wide code
search, a recent activity timeline, Progressive Web App support, advanced rendered Markdown
comparisons and optional Git management or repository modification tools. Cross-device review
synchronization is also outside the initial scope. These ideas carry no phase commitment. Do not
build placeholders for them.

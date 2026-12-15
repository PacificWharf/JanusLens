# JanusLens roadmap

[Technical specification](DEVELOPMENT.md) · [Project overview](README.md)

Phases 0 and 1 cover tooling and documentation. Application implementation begins in Phase 2. The
phases describe scope and completion criteria. A completed phase does not authorize work on the next
phase or publication.

Add focused tests with each behavior, including failure paths. Run the applicable formatting, lint,
type-check, Jest and build checks in
[development conventions](DEVELOPMENT.md#development-and-testing-conventions). Record what ran, what
passed and what remains unverified. Use isolated fixtures throughout. Phase 8 brings the pieces
together and verifies the distribution on real target platforms.

## Phase 0 — Development environment

**Completed.** The npm package, lockfile, TypeScript ES module build, Jest, ESLint and Prettier are
in place. The source import test and development checks passed on Node.js 26 LTS. The compiled CLI
exits without performing application work. A package dry run confirmed the executable and excluded
private files.

## Phase 1 — Project specification and documentation

**Documentation prepared for review.**

- The README identifies the project, distinguishes planned usage from available tooling, explains
  the network exposure and includes the supplied logo and FAQ.
- The technical reference defines the initial release, review semantics, trust boundaries,
  development conventions and unresolved decisions. The roadmap gives every phase verifiable
  outcomes.
- Verify local links, the logo, example settings and formatting. Confirm the public documents are
  eligible for version control and private agent instructions remain ignored. Leave the MIT license,
  dependencies and application code unchanged.

## Phase 2 — CLI and configuration management

- Exercise help, version, list, configuration location, track and untrack through source and
  compiled CLI invocations. Verify relative and absolute file and directory paths, nested paths,
  duplicate roots, errors outside Git and operation with the server stopped.
- Create missing per-user settings with the documented defaults and platform paths. Verify first
  use, existing configuration preservation, invalid JSON, failed writes and competing writers with
  isolated fixtures. Resolve how the CLI edits listening settings.
- Confirm untracking leaves the repository untouched. Verify startup settings can be resolved from
  an unrelated directory. Actual server startup and port handling are verified in Phase 4.

## Phase 3 — Git integration

- Use disposable working trees to verify repository identity, branch and `HEAD`, status, history,
  tree browsing, file retrieval and meaningful per-file counts across multiple repositories.
- Compare working tree against `HEAD`, unstaged and staged changes, the latest commit, selected
  commits and complete files. Cover mixed staging, untracked and ignored paths, additions,
  deletions, renames, conflicts, binary content, unusual filenames and absent baselines.
- Test path containment and argument safety, including indirect escapes and repository-controlled
  helpers. Verify inspection leaves files, index and history unchanged and never runs repository
  code.

## Phase 4 — Express server, repository monitoring and WebSockets

- Start from persisted settings outside a repository. Verify the default listener, clear busy-port
  failure and HTTP delivery of compiled assets, Git queries, file reads and configuration updates.
- Test valid and conflicting edits via CLI, file and HTTP. Confirm live additions and removals
  update access, watchers and subscriptions. Report settings awaiting restart.
- Exercise Chokidar with working-tree and Git metadata event bursts. Verify debouncing, independent
  WebSocket subscriptions, connection health and recovery with changes missed during disconnection.
- Test rejected traversal, ignored content and Git metadata access, invalid inputs, inappropriate
  origins and DNS rebinding attempts for applicable HTTP and WebSocket flows.

## Phase 5 — Mobile-first user interface

- On narrow and wide displays, switch repositories, inspect status, browse files and commits, select
  comparisons and navigate between changes. Exercise the configuration interface and invalid edits.
- Verify dark-only styling, contrast, touch targets, syntax highlighting, line numbers, context
  expansion, code and file copying, wrapping and font controls, unified and side-by-side views.
  Reload to confirm preference persistence.
- Simulate background suspension and reconnect. Verify connection feedback, resubscription and full
  state refresh. A new version must be announced without replacing the active diff or moving the
  reader. Test intentional refresh and delayed responses across repository switches.

## Phase 6 — Review checkpoints and review status

- Save exact displayed versions in IndexedDB for tracked, uncommitted and untracked files. Verify
  reconstruction, stable identity, reload and restart persistence, separate devices and storage
  errors.
- Reproduce the [review race and commit cases](DEVELOPMENT.md#acceptance-example). Verify comparison
  with the saved version, replacement, manual return to `HEAD` and automatic cleanup only for an
  exact matching commit. Keep differing committed content reviewable on a clean working tree.
- Exercise all three personal states independently of Git status. Test individual and bulk actions,
  reviewed-file filtering and invalidation after an edit. Confirm unseen versions never get
  accepted.

## Phase 7 — Markdown rendering, annotations and review tools

- Switch among Markdown diff, raw source and sanitized preview while retaining the displayed version
  and review state. Verify basic file annotations persist locally and stay isolated by repository
  and browser.
- Test hostile markup, links, embedded resources, script attempts and paths outside the repository.
  Verify no script executes or external resource loads automatically. Confirm supported local
  resources respect repository boundaries and ignore rules.

## Phase 8 — Cross-platform validation, integration testing and npm release preparation

- Run the complete suite and exercise the end-to-end workflow on Linux, Windows and macOS with
  representative mobile and desktop browsers. Record tested versions, limitations and any gaps.
- Verify the built package in isolated global-install and temporary execution scenarios. Check the
  `januslens` command, bundled assets, configuration preservation across upgrades, working-directory
  independence and behavior on occupied ports.
- Follow a live edit from a disposable repository through notification, intentional refresh,
  checkpoint comparison and commit cleanup. Include interrupted connections and concurrent settings
  changes in integration coverage.
- Inspect package contents for missing assets, private files and unintended data. Reconcile the
  README with verified behavior and document release checks. Stop at a reviewed release candidate.
  Publishing requires separate approval.

## Future candidates

The [possible extensions](DEVELOPMENT.md#beyond-the-initial-release) are outside these completion
criteria. They require separate decisions before scheduling or implementation.

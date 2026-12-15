<img src="docs/januslens.svg" width="80" height="80" alt="JanusLens logo">

# JanusLens

**Observe. Compare. Review.**

A live, local-first code review workspace for iterative development.

A [Pacific Wharf project](https://github.com/PacificWharf/JanusLens) · [MIT license](LICENSE) ·
[Technical specification](DEVELOPMENT.md) · [Roadmap](ROADMAP.md)

> **Development status** — Phase 1 defines the product. The repository contains working development
> tools, an empty CLI entry point and a smoke test. The server, commands and review interface
> described below are planned. The examples are for the intended release.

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

## Before starting a server

> **Trusted networks only.** The planned default `0.0.0.0:9448` listens on every IPv4 interface.
> There is no login, account system or role separation. **Anyone who can reach the server can read
> exposed repositories and change the configuration**, including adding other Git repositories
> accessible to the server process.

Choose a listening address and network access rules appropriate for the machine. For use on the same
machine only, set `host` to `127.0.0.1` before starting. For mobile review, use the server's
reachable LAN address and port on a network you trust. JanusLens will never set up port forwarding,
UPnP or public tunnels. You are responsible for securing any external access.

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
januslens
```

For temporary execution, use `npx januslens`. Once a repository is tracked, start the server from
any directory. Tracking and untracking also work with the server stopped.

| Command                    | Intended behavior                                                               |
| -------------------------- | ------------------------------------------------------------------------------- |
| `januslens`                | Start with the saved configuration. Report a busy port without switching ports. |
| `januslens track`          | Track the repository containing the current directory.                          |
| `januslens track <path>`   | Track the repository containing a file or directory.                            |
| `januslens untrack`        | Stop tracking the current repository.                                           |
| `januslens untrack <path>` | Stop tracking the repository containing the given path.                         |
| `januslens list`           | List tracked repositories.                                                      |
| `januslens config`         | Show the configuration file location.                                           |
| `januslens --help`         | Show usage.                                                                     |
| `januslens --version`      | Show the installed version.                                                     |

Paths can be relative or absolute. Each working-tree root appears once, even if you track several
subdirectories. Invalid paths and paths outside Git working trees produce an explanatory error.

## Planned configuration and storage

JanusLens will create one JSON file per operating-system user in the platform's application
configuration directory, respecting XDG on Linux. Initialization happens at installation where
practical and otherwise on first execution. Installation and upgrades preserve existing settings.

```json
{
    "host": "0.0.0.0",
    "port": 9448,
    "tracked": []
}
```

`tracked` holds absolute Git working-tree roots. Display names normally come from directory names.
Manage the list with the CLI, edit settings in the browser, or edit the file located by
`januslens config`. Tracking changes take effect live. Host or port changes may require a restart.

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

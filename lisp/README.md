# obaq-mode

`obaq-mode` renders Obsidian Bases and DataviewJS code blocks by invoking the `obaq` CLI.  Rendered output is read-only and can be toggled per block or for all blocks.

## Requirements

- Emacs 27.2+
- `obsidian.el`
- `markdown-mode`
- `obaq` CLI on your PATH

## Installation

```elisp
(use-package obaq-mode
  :vc (:url "https://github.com/knu/obaq")
  :custom
  (obaq-mode t))
```

## Usage

Enable global `obaq-mode` and use its key bindings in `obsidian-mode` buffers.

Key bindings (in `obsidian-mode` via `obaq-buffer-mode`):

- `C-c C-q v` Enter `gfm-view-mode` and enable `obaq-view-mode`
- `C-c C-q t` Toggle the block at point
- `C-c C-q i` Update the vault index and refresh displayed query results
- `C-c C-q a` Toggle all blocks
- `C-c C-q c` Clear rendered output (restore all blocks)
- `C-c C-q q` Toggle `obaq-buffer-mode`

Key bindings (in `gfm-view-mode` via `obaq-view-mode`):

- `q`   Exit `obaq-view-mode` and restore blocks
- `I`   Update the vault index and refresh displayed query results
- `RET` Follow link at point (`obsidian-follow-link-at-point`)
- `TAB` Next link (`markdown-next-link`)
- `S-TAB` Previous link (`markdown-previous-link`)

### Refresh the vault index

With an indexed CLI, ordinary rendering reads the last committed index.
Run `M-x obaq-mode-update-index` to update it.  Emacs remains available
during the update, and query results already displayed in the current
buffer refresh when it succeeds.  This command requires an `obaq` CLI
with the `index` subcommand.

To keep the index current while editing, run `obaq watch` for the vault.
Re-render a block with `C-c C-q r` to read the latest indexed data.

## Customization

- `obaq-mode-command`

  Absolute path or executable name on `exec-path` for the `obaq` CLI.
  Set this in your own Emacs configuration.

- `obaq-mode-format`

  Output format (default: `markdown`).

- `obaq-enable-code-block-formatter-p`

  When non-nil, code fences like ` ```lang formatter=NAME ` are
  replaced by the output of the executable at `VAULT/.bin/NAME` (VAULT
  is `obsidian-directory`).  The block contents are sent on stdin and
  the command output is inserted as markdown.  The formatter runs only
  in `obaq-view-mode`.  If the executable is missing or not
  executable, the block is left unchanged.  Environment variables
  `CODE_FENCE` and `CODE_LANGUAGE` are set for the command.

- `obaq-auto-view-enter-p`

  Automatically enter `obaq-view-mode` when enabling
  `obaq-buffer-mode` and renderable blocks are present.  Auto-enter
  runs once per buffer, even across major mode changes.

## DataviewJS

DataviewJS is disabled by default in Emacs.  Use a DataviewJS-capable `obaq` CLI and set the absolute paths of trusted local vault roots in your Emacs configuration.

```elisp
(setq obaq-dataviewjs-trusted-vaults '("~/Notes/Personal"))
```

The usual view, toggle, and refresh commands then render top-level, triple-backtick `dataviewjs` fences.  Automatic rendering and refreshes after saves and reverts can also run scripts.
File-local variables and `.dir-locals.el` cannot add a vault to this list.

Trust every note and custom `dv.view()` script that may be executed in an enabled vault.  DataviewJS runs with the CLI's privileges, including access to local files and the network.  Keep shared or imported notes in vaults outside the list unless you trust their code.  Node's `vm` module provides no security boundary for untrusted scripts.  [Node.js VM documentation](https://nodejs.org/api/vm.html)

## License

Licensed under the 2-clause BSD license.  See LICENSE for details.

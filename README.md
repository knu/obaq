# obaq

CLI query processor for Obsidian Bases and DataviewJS

This tool aims to process Base queries with compatibility against the Obsidian Bases specifications.
For authoritative behavior and examples, refer to the official Obsidian documentation:
```
https://help.obsidian.md/bases
https://help.obsidian.md/bases/syntax
https://help.obsidian.md/bases/functions
https://help.obsidian.md/formulas
```

## Installation

Requires Node.js 22 or later.

```sh
npm install
npm run build
```

## Usage

```sh
obaq [run] [-d VAULT_DIR] [-f FORMAT] [-l LANGS] (-e QUERY | PATH.md)
obaq index [-d VAULT_DIR]
```

- `-d|--directory VAULT_DIR`: Path to the Obsidian vault directory (defaults to current directory, searches for vault root).
- `-e|--eval QUERY`: Query text or `@FILE` to load from a file (use `@-` for stdin).
- `-t|--this PATH`: Use this note as the current file when evaluating a query directly or reading Markdown from stdin.  Resolve the path from the working directory.
- `-l|--language LANGS`: Enabled query languages (default `bases,dataviewjs`).  Use `-l bases` or `-l dataviewjs` to process only that language.
- `PATH.md`: Markdown file containing fenced `base` or `dataviewjs` blocks to evaluate and replace (use `-` for stdin).
- `-f|--format FORMAT`: Select `json`, `csv`, `md`, or `markdown`.  Bases queries passed to `-e` default to JSON.  DataviewJS queries and Markdown files default to Markdown.
- `--title-width MODE`: Table width calculation for Markdown output: `markup` (default) or `title`.

`run` is the default command. Existing invocations such as `obaq PATH.md` still work.
Specify either `-e/--eval` or a Markdown file.  You cannot use both at once.
For `-e @FILE`, `.base`, `.yaml`, and `.yml` select Bases, and `.dvjs` and `.js` select DataviewJS.
For inline queries, stdin, and files with other extensions, obaq detects Bases YAML mappings and otherwise uses DataviewJS.  Use `-l` with one language to select it explicitly.

### Index a vault

Build an index before querying a large vault:

```sh
obaq index -d vault
obaq run -d vault vault/Dashboard.md
```

Once the index exists, Bases and DataviewJS queries reuse parsed notes and
refresh added, changed, and deleted notes. Run `obaq index` again to update
the index without evaluating a query. Unindexed vaults are read directly.

The index requires Node.js 22.13 or later and uses Node's built-in SQLite.
It stores local copies of parsed note data in `$XDG_CACHE_HOME/obaq/vaults`
(default `~/.cache/obaq/vaults`). The cache can be deleted to recover disk
space and built again with `obaq index`.

### DataviewJS

```sh
obaq -d vault -e 'dv.list(dv.pages("#project").file.link)'
obaq -d vault -t vault/Dashboard.md -e @report.dvjs
obaq vault/Dashboard.md
obaq -l bases vault/Dashboard.md
```

DataviewJS runs with the CLI process's privileges.  Use `-l bases` when processing input you do not trust.
DataviewJS defaults to Markdown output.  JSON contains an ordered array of render operations.  CSV requires a single `dv.table()` result per script or block.

Scripts can query Markdown notes with `dv.current()`, `dv.page()`, `dv.pages()`, and `dv.pagePaths()`.
Page sources support tags, folders, files, incoming and outgoing links, and boolean combinations.
Page data includes frontmatter, standalone `field:: value` lines, tasks, tags, and links.  Results support DataArray operations such as `where`, `sort`, `groupBy`, and property access such as `dv.pages().file.name`.
Use `dv.list()`, `dv.table()`, `dv.taskList()`, and the text render helpers to produce output.
`dv.date()` and `dv.duration()` return Luxon values.  Use `await dv.io.load(path)` to read vault files and `await dv.view(path, input)` to run a custom view from `path.js` or `path/view.js` in the vault.

This covers a subset of the DataviewJS API.  DQL queries and Obsidian's DOM and plugin APIs are outside this implementation.

## Output Format

The tool outputs JSON with the following structure:

```json
{
  "columns": [
    {
      "id": "formula.title",
      "displayName": "Title",
      "size": 286
    }
  ],
  "rows": [
    {
      "formula.title": "[Note Title](Notes/Note%20Title.md)",
      "formula.updated": "2024-01-20T14:45:00.000Z",
      "note.created": "2024-01-15T10:30:00.000Z"
    }
  ]
}
```

### Columns
- `id`: Column identifier (e.g., `formula.title` or `note.propertyName`)
- `displayName`: Human-readable column name
- `size`: Optional column width

### Rows
Each row contains values for the columns specified in the query's `order` field.

## Query Format

The tool supports YAML queries with the following structure:

```yaml
formulas:
  title: file.asLink(title)
  updated: updated.format("YYYY-MM-DD HH:mm:ss")
properties:
  formula.title:
    displayName: Title
  formula.updated:
    displayName: Updated
views:
  - type: table
    name: Table
    filters:
      and:
        - file.folder == "ChatGPT"
        - file.name != file.folder
    order:
      - formula.title
      - formula.updated
    sort:
      - property: formula.updated
        direction: DESC
    columnSize:
      formula.title: 286
```

### Formulas
JavaScript-like expressions evaluated in the context of each file:
- `file.name`: File name without extension
- `file.folder`: Folder path
- `file.path`: Full relative path
- `file.asLink(title)`: Generate a Markdown link
- All frontmatter properties are available as variables

### Filters
Boolean expressions or nested `and`/`or` structures:
```yaml
filters:
  and:
    - file.folder == "Notes"
    - created > "2024-01-01"
```

### Note on Date Handling

YAML datetime values are preserved as `Date` instances when parsed from frontmatter.  Format them explicitly when needed:
```yaml
updated: updated.format("YYYY-MM-DD HH:mm:ss")
```

## Examples

```sh
# Build the project
npm run build

# Query with inline YAML
node dist/cli.js -d test-vault -e "$(cat test-vault/query.base)"

# Query from file (inside vault)
node dist/cli.js -d test-vault -e @test-vault/query.base

# Process a Markdown file containing ```base blocks
node dist/cli.js -d test-vault test-vault/query.md

# Process stdin as Markdown (uses cwd as base)
cat test-vault/query.md | node dist/cli.js - -f markdown

# Output as CSV
node dist/cli.js -d test-vault -e @test-vault/query.base -f csv

# Output as markdown table
node dist/cli.js -d test-vault -e @test-vault/query.base -f md

# Run from within vault (auto-detects vault root)
cd test-vault
node ../dist/cli.js -e @query.base
```

## License

Copyright (c) 2025-2026 Akinori Musha

Licensed under the 2-clause BSD license.  See LICENSE for details.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./cli.js", import.meta.url));

async function makeVault(t: import("node:test").TestContext) {
  const scratch = resolve(".tmp");
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, "dataviewjs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const vault = join(root, "vault");
  await mkdir(join(vault, "Notes"), { recursive: true });
  await mkdir(join(vault, "views", "report"), { recursive: true });
  await writeFile(join(vault, "notes.txt"), "text file");
  await writeFile(join(vault, "Dashboard.md"), "# Dashboard\n");
  await writeFile(
    join(vault, "Notes", "2025-04-03.md"),
    [
      "---",
      "title: Project",
      "tags: [projects/active]",
      "related: ['[[Dashboard]]']",
      "file: reserved field",
      "---",
      "",
      "Score:: 4",
      "State:: ready",
      "",
      "## **Active** tasks",
      "",
      "- [ ] Parent [due:: 2025-04-04]",
      "  - [x] Child",
      "",
      "## Later",
      "",
      "- [ ] Follow up 📅 2025-04-06",
      "",
      "```js",
      "Score:: 99",
      "```",
    ].join("\n")
  );
  await writeFile(
    join(vault, "views", "report", "view.js"),
    [
      'const raw = await dv.io.load("../notes.txt", "Notes/2025-04-03.md");',
      'await dv.executeJs("dv.header(2, dv.current().file.name)");',
      "dv.paragraph(`${input}: ${raw}`);",
    ].join("\n")
  );
  return { root, vault };
}

function obaq(vault: string, args: string[], input?: string) {
  return spawnSync(process.execPath, [cli, "-d", vault, ...args], {
    encoding: "utf8",
    input,
    timeout: 5000,
  });
}

test("DataviewJS -e queries pages, inline metadata, links, tasks, and dates", async (t) => {
  const { vault } = await makeVault(t);
  const result = obaq(
    vault,
    ["--this", join(vault, "Dashboard.md"), "-f", "json", "-e", "@-"],
    [
      'const pages = dv.pages(`(#projects and "Notes") or #other`);',
      "const page = pages.where(p => p.score > 1).sort(p => p.score).first();",
      'dv.table(["title", "score", "state", "day"], [[page.title, page.score, page.state, page.file.day.toFormat("yyyy-MM-dd")]]);',
      'dv.list(dv.pages("[[]]").file.path);',
      'dv.list(dv.pagePaths("outgoing([[2025-04-03]])"));',
      "dv.list(dv.pages().file.tasks.where(t => t.completed).text);",
      "dv.list(page.file.tasks.where(t => t.due && /Active tasks/.test(t.section)).map(t => t.due.toISODate()));",
      "dv.list(page.file.tasks.where(t => t.due && /Later/.test(t.section)).map(t => t.due.toISODate()));",
      "dv.paragraph(dv.current().file.name);",
    ].join("\n")
  );
  assert.equal(result.status, 0, result.stderr || String(result.error ?? ""));
  assert.deepEqual(JSON.parse(result.stdout), [
    {
      type: "table",
      headers: ["title", "score", "state", "day"],
      rows: [["Project", 4, "ready", "2025-04-03"]],
    },
    { type: "list", values: ["Notes/2025-04-03.md"] },
    { type: "list", values: ["Dashboard.md"] },
    { type: "list", values: ["Child"] },
    { type: "list", values: ["2025-04-04"] },
    { type: "list", values: ["2025-04-06"] },
    { type: "element", tag: "p", value: "Dashboard" },
  ]);
});

test("Markdown detects both block languages and can select either one", async (t) => {
  const { vault } = await makeVault(t);
  const path = join(vault, "Dashboard.md");
  const note = [
    "---",
    "example: |",
    "  ```dataviewjs",
    "  throw new Error('frontmatter');",
    "  ```",
    "---",
    "",
    "Before",
    "",
    "> ```dataviewjs",
    '> await dv.view("views/report", "Loaded");',
    "> ```",
    "",
    "```base",
    "filters: file.name == 'Dashboard'",
    "views: [{type: table, name: Report, order: [file.name]}]",
    "```",
    "",
    "After",
  ].join("\n");
  await writeFile(path, note);
  const bases = obaq(vault, ["-l", "bases", path]);
  assert.equal(bases.status, 0, bases.stderr);
  assert.match(bases.stdout, /> ```dataviewjs\n> await dv\.view/);
  assert.match(bases.stdout, /\| file.name \|/);
  const both = obaq(vault, [path]);
  assert.equal(both.status, 0, both.stderr);
  assert.match(both.stdout, /throw new Error\(\x27frontmatter\x27\)/);
  assert.match(both.stdout, /> ## Dashboard\n> \n> Loaded: text file/);
  assert.match(both.stdout, /\| file.name \|/);
  assert.match(both.stdout, /After\n$/);
  const dataview = obaq(vault, ["--language", "dataviewjs", path]);
  assert.equal(dataview.status, 0, dataview.stderr);
  assert.match(dataview.stdout, /> ## Dashboard\n> \n> Loaded: text file/);
  assert.match(dataview.stdout, /```base\nfilters:/);
});

test("DataviewJS reads a script file and formats a CSV table", async (t) => {
  const { root, vault } = await makeVault(t);
  const path = join(root, "report.dvjs");
  await writeFile(
    path,
    'dv.table(["Name", "Value"], [[dv.page("Dashboard").file.name, "a,b"]]);'
  );
  const result = obaq(vault, ["-f", "csv", "-e", "@" + path]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trimEnd(), 'Name,Value\nDashboard,"a,b"');
  const links = obaq(vault, [
    "-e",
    'dv.table(["Note", "Section"], [[dv.fileLink("Dashboard"), dv.sectionLink("Dashboard", "Heading", true, "Excerpt")]]);',
  ]);
  assert.equal(links.status, 0, links.stderr);
  assert.match(links.stdout, /\[\[Dashboard\]\]/);
  assert.match(links.stdout, /!\[\[Dashboard#Heading\\\|Excerpt\]\]/);
  const disabled = obaq(vault, ["-l", "bases", "-e", "@" + path]);
  assert.equal(disabled.status, 1);
  assert.match(disabled.stderr, /dataviewjs is disabled/);
});

test("inline Bases YAML is detected and retains its JSON default", async (t) => {
  const { vault } = await makeVault(t);
  const result = obaq(vault, [
    "-e",
    [
      "filters: file.name == 'Dashboard'",
      "views: [{type: table, name: Report, order: [file.name]}]",
    ].join("\n"),
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).rows, [
    { "file.name": "Dashboard" },
  ]);
});

test("DataviewJS renders note links without the Markdown extension", async (t) => {
  const { vault } = await makeVault(t);
  await writeFile(join(vault, "Notes", "Next.md"), "# Next");
  const result = obaq(vault, [
    "-e",
    [
      'const { file, title } = dv.page("Notes/Next.md");',
      'dv.paragraph(dv.fileLink(file.path, false, "Notes / " + (title ?? file.name)));',
      'dv.list([file.path, file.link.path, dv.page(file.link).file.name, dv.page("Notes/2025-04-03").title]);',
      'dv.table(["Heading", "Block", "Image"], [[dv.sectionLink(file.path, "Next"), dv.blockLink(file.path, "entry"), dv.fileLink("Notes/Map.png", true)]]);',
    ].join("\n"),
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^\[\[Notes\/Next\|Notes \/ Next\]\]$/m);
  assert.match(
    result.stdout,
    /- Notes\/Next\.md\n- Notes\/Next\.md\n- Next\n- Project/
  );
  assert.match(result.stdout, /\[\[Notes\/Next#Next\]\]/);
  assert.match(result.stdout, /\[\[Notes\/Next#\^entry\]\]/);
  assert.match(result.stdout, /!\[\[Notes\/Map\.png\]\]/);
  const bases = obaq(vault, [
    "-e",
    [
      'filters: file.path == "Notes/Next.md"',
      "views: [{type: table, name: Notes, order: [note.title]}]",
    ].join("\n"),
  ]);
  assert.equal(bases.status, 0, bases.stderr);
  assert.deepEqual(JSON.parse(bases.stdout).rows, [
    { "note.title": "Notes/Next.md" },
  ]);
});

test("DataviewJS reports errors with the block location and confines vault reads", async (t) => {
  const { root, vault } = await makeVault(t);
  await writeFile(join(root, "outside.txt"), "outside");
  await symlink(join(root, "outside.txt"), join(vault, "outside.txt"));
  const result = obaq(
    vault,
    ["-"],
    [
      "# Report",
      "",
      "```dataviewjs",
      'dv.paragraph(await dv.io.load("outside.txt"));',
      "```",
    ].join("\n")
  );
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(
    result.stderr,
    /<stdin>:3: Error: Dataview path is outside the vault: outside\.txt/
  );
});

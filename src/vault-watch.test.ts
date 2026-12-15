import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./cli.js", import.meta.url));

test("watch updates changed files and tracks directory moves", async (t) => {
  const scratch = resolve(".tmp");
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, "vault-watch-"));
  const vault = join(root, "vault");
  const notes = join(vault, "Notes");
  await mkdir(notes, { recursive: true });
  const initial = join(notes, "First.md");
  await writeFile(initial, "Title:: Initial\n");
  const env = { ...process.env, XDG_CACHE_HOME: join(root, "cache") };
  const watcher = spawn(process.execPath, [cli, "watch", "-d", vault], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exit = once(watcher, "exit");
  t.after(async () => {
    watcher.kill();
    await exit;
    await rm(root, { recursive: true, force: true });
  });
  let status = "";
  let errors = "";
  watcher.stdout.setEncoding("utf8").on("data", (data) => {
    status += data;
  });
  watcher.stderr.setEncoding("utf8").on("data", (data) => {
    errors += data;
  });
  await waitFor(async () => {
    assert.equal(watcher.exitCode, null, errors);
    return status.includes("Watching vault:") ? true : undefined;
  });

  async function output(language: string, query: string) {
    assert.equal(watcher.exitCode, null, errors);
    const child = spawn(
      process.execPath,
      [cli, "-d", vault, "-l", language, "-e", query],
      {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    const closed = once(child, "close");
    let result = "";
    let error = "";
    child.stdout.setEncoding("utf8").on("data", (data) => {
      result += data;
    });
    child.stderr.setEncoding("utf8").on("data", (data) => {
      error += data;
    });
    const [code] = await closed;
    assert.equal(code, 0, error);
    return result;
  }

  const notesQuery =
    "dv.table(['Path', 'Title'], dv.pages().map(p => [p.file.path, p.title]));";
  const attachmentsQuery =
    "filters: file.ext == 'png'\nviews: [{type: table, name: Attachments, order: [file.path, file.size]}]";
  assert.match(await output("dataviewjs", notesQuery), /Initial/);
  await writeFile(join(notes, "Replacing.tmp"), "Title:: Updated\n");
  await rename(join(notes, "Replacing.tmp"), initial);
  await waitFor(async () =>
    (await output("dataviewjs", notesQuery)).includes("Updated")
      ? true
      : undefined
  );

  // Replacing a file can leave a file-level watcher on its old inode.
  await rm(initial);
  await waitFor(async () =>
    (await output("dataviewjs", notesQuery)).includes("First.md")
      ? undefined
      : true
  );

  // Move a directory with existing contents into the watched tree.
  const imported = join(root, "Imported");
  await mkdir(imported);
  await writeFile(join(imported, "asset.png"), "asset");
  await writeFile(join(imported, "Second.md"), "Title:: Imported\n");
  await rename(imported, join(vault, "Imported"));
  await waitFor(async () => {
    const results = await output("dataviewjs", notesQuery);
    const attachments = await output("bases", attachmentsQuery);
    return results.includes("Imported/Second.md") &&
      attachments.includes("Imported/asset.png")
      ? true
      : undefined;
  });

  await rename(join(vault, "Imported"), join(vault, "Moved"));
  await waitFor(async () => {
    const results = await output("dataviewjs", notesQuery);
    const attachments = await output("bases", attachmentsQuery);
    return results.includes("Moved/Second.md") &&
      attachments.includes("Moved/asset.png") &&
      !results.includes("Imported/Second.md") &&
      !attachments.includes("Imported/asset.png") &&
      !results.includes("First.md")
      ? true
      : undefined;
  });
  watcher.kill("SIGTERM");
  assert.deepEqual(await exit, [0, null], errors);
});

async function waitFor<T>(probe: () => Promise<T | undefined>): Promise<T> {
  const deadline = performance.now() + 5000;
  do {
    const result = await probe();
    if (result !== undefined) return result;
    await setTimeout(30);
  } while (performance.now() < deadline);
  assert.fail("Timed out waiting for the vault index");
}

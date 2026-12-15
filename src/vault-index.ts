import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { deserialize, serialize } from "node:v8";
import { parseDataviewNote, parsedDataviewNotes } from "./dataview-index.js";
import { Link } from "./functions.js";
import { addVaultBacklinks, makeVaultNote, visitVaultFiles } from "./parser.js";
import type { ObsidianFile } from "./types.js";

interface IndexedNote {
  content: string;
  frontmatter: Record<string, unknown>;
  tags: string[];
  links: Pick<Link, "path" | "display">[];
  embeds: Pick<Link, "path" | "display">[];
  dataview: ReturnType<typeof parseDataviewNote>;
}

interface IndexEntry {
  path: string;
  fingerprint: string;
  size: number;
  birthtime: number;
  mtime: number;
  note: Uint8Array | null;
}

export async function loadVault(vault: string, update = false) {
  const index = await vaultIndexPath(vault);
  if (!update) {
    const files = await readIndex(index);
    if (files) return files;
  }
  await updateIndex(vault, index);
  const files = await readIndex(index);
  if (!files) throw new Error("Vault index disappeared after updating.");
  return files;
}

export async function indexVault(
  vault: string,
  changed?: ReadonlySet<string>,
  beforeDirectory?: (path: string) => void
) {
  return updateIndex(
    vault,
    await vaultIndexPath(vault),
    changed,
    beforeDirectory
  );
}

async function vaultIndexPath(vault: string) {
  const root = await realpath(vault);
  const cacheHome = process.env.XDG_CACHE_HOME;
  const cacheDir =
    cacheHome && isAbsolute(cacheHome) ? cacheHome : join(homedir(), ".cache");
  const key = createHash("sha256").update(root).digest("hex");
  return join(cacheDir, "obaq", "vaults", `${key}-v2.sqlite`);
}

async function readIndex(index: string) {
  try {
    await stat(index);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(index, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    if (!isReady(db)) return;
    const rows = db
      .prepare("SELECT path, size, birthtime, mtime, note FROM files")
      .all() as unknown as Omit<IndexEntry, "fingerprint">[];
    // Match the ordering of a depth-first walk, including prefixes shared by
    // directories and files with extensions. A filename cannot contain NUL.
    const entries = rows.map((row) => ({
      row,
      order: Buffer.from(row.path.split(sep).join("\\0")),
    }));
    entries.sort((a, b) => Buffer.compare(a.order, b.order));
    return addVaultBacklinks(entries.map(({ row }) => restoreFile(row)));
  } finally {
    db.close();
  }
}

function isReady(db: DatabaseSync) {
  return db.prepare("PRAGMA user_version").get()?.user_version === 2;
}

async function updateIndex(
  vault: string,
  index: string,
  changed?: ReadonlySet<string>,
  beforeDirectory?: (path: string) => void
) {
  await mkdir(dirname(index), { recursive: true, mode: 0o700 });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(index);
  try {
    db.exec(`
      PRAGMA busy_timeout = 1000;
      CREATE TABLE IF NOT EXISTS files (
        path TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        size INTEGER NOT NULL,
        birthtime REAL NOT NULL,
        mtime REAL NOT NULL,
        note BLOB
      ) STRICT
    `);
    for (let attempt = 0; attempt < 3; attempt++) {
      const version = db.prepare("PRAGMA data_version");
      const scanVersion = version.get()?.data_version;
      const initialized = isReady(db);
      const scopes =
        initialized && changed ? topLevelPaths(changed) : [undefined];
      const changes = await scanIndexChanges(
        vault,
        db,
        scopes,
        beforeDirectory
      );
      db.exec("BEGIN IMMEDIATE");
      try {
        // Another process may have completed a newer scan while file IO was
        // in progress. Check after taking the write lock and retry if needed.
        if (version.get()?.data_version === scanVersion) {
          writeChanges(db, changes);
          if (!initialized) db.exec("PRAGMA user_version = 2");
          db.exec("COMMIT");
          return {
            updated: changes.updated.length,
            reused: changes.reused,
            removed: changes.removed.size,
          };
        }
        db.exec("ROLLBACK");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    throw new Error("Vault index was updated concurrently. Try again.");
  } finally {
    db.close();
  }
}

function topLevelPaths(paths: ReadonlySet<string>) {
  return [...paths].filter((path) => {
    for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) {
      if (paths.has(parent)) return false;
    }
    return true;
  });
}

async function scanIndexChanges(
  vault: string,
  db: DatabaseSync,
  scopes: (string | undefined)[],
  beforeDirectory?: (path: string) => void
) {
  const scopedPaths = db.prepare(
    "SELECT path FROM files WHERE path = ? OR (path >= ? AND path < ?)"
  );
  const allPaths = db.prepare("SELECT path FROM files");
  const fingerprint = db.prepare(
    "SELECT fingerprint FROM files WHERE path = ?"
  );
  const nextSeparator = String.fromCharCode(sep.charCodeAt(0) + 1);
  const removed = new Set<string>();
  const updated: IndexEntry[] = [];
  let reused = 0;
  for (const scope of scopes) {
    const previous =
      scope === undefined
        ? allPaths.all()
        : scopedPaths.all(scope, scope + sep, scope + nextSeparator);
    for (const row of previous) removed.add(row.path as string);

    await visitVaultFiles(
      vault,
      async (path, stats, read) => {
        const current = fileFingerprint(stats);
        if (fingerprint.get(path)?.fingerprint === current) {
          reused++;
        } else {
          updated.push({
            path,
            fingerprint: current,
            size: stats.size,
            birthtime: stats.birthtimeMs,
            mtime: stats.mtimeMs,
            note: extname(path) === ".md" ? serializeNote(await read()) : null,
          });
        }
        removed.delete(path);
      },
      scope,
      beforeDirectory
    );
  }
  return { updated, removed, reused };
}

function fileFingerprint(stats: Stats) {
  return [
    stats.dev,
    stats.ino,
    stats.size,
    stats.mtimeMs,
    stats.ctimeMs,
    stats.birthtimeMs,
  ].join(":");
}

function writeChanges(
  db: DatabaseSync,
  changes: { updated: IndexEntry[]; removed: Set<string> }
) {
  const write = db.prepare(
    "INSERT OR REPLACE INTO files (path, fingerprint, size, birthtime, mtime, note) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const remove = db.prepare("DELETE FROM files WHERE path = ?");
  for (const entry of changes.updated) {
    write.run(
      entry.path,
      entry.fingerprint,
      entry.size,
      entry.birthtime,
      entry.mtime,
      entry.note
    );
  }
  for (const path of changes.removed) remove.run(path);
}

function serializeNote(source: ObsidianFile) {
  const file = source.file;
  const note: IndexedNote = {
    content: source.content,
    frontmatter: file.frontmatter,
    tags: file.tags,
    links: file.links,
    embeds: file.embeds,
    dataview: parseDataviewNote(source),
  };
  return serialize(note);
}

function restoreFile(entry: Omit<IndexEntry, "fingerprint">): ObsidianFile {
  const note = entry.note
    ? (deserialize(entry.note) as IndexedNote)
    : undefined;
  const source = makeVaultNote(
    entry.path,
    {
      size: entry.size,
      birthtime: new Date(entry.birthtime),
      mtime: new Date(entry.mtime),
    },
    note?.content ?? "",
    note?.frontmatter ?? {},
    note?.tags ?? []
  );
  if (note) {
    const links = note.links.map(
      ({ path, display }) => new Link(path, display)
    );
    const embeds = note.embeds.map(
      ({ path, display }) => new Link(path, display)
    );
    source.file.setLinkResolver(() => links);
    source.file.setEmbedResolver(() => embeds);
    parsedDataviewNotes.set(source, note.dataview);
  }
  return source;
}

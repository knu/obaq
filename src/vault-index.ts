import { createHash } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { parseDataviewNote, parsedDataviewNotes } from "./dataview-index.js";
import { Link } from "./functions.js";
import { makeVaultNote, parseVault } from "./parser.js";
import type { ObsidianFile } from "./types.js";

interface IndexedNote {
  content: string;
  frontmatter: Record<string, unknown>;
  tags: string[];
  links: Pick<Link, "path" | "display">[];
  embeds: Pick<Link, "path" | "display">[];
  dataview: ReturnType<typeof parseDataviewNote>;
}

export async function loadVault(vault: string, createIndex = false) {
  const root = await realpath(vault);
  const cacheHome = process.env.XDG_CACHE_HOME;
  const cacheDir =
    cacheHome && isAbsolute(cacheHome) ? cacheHome : join(homedir(), ".cache");
  const key = createHash("sha256").update(root).digest("hex");
  const path = join(cacheDir, "obaq", "vaults", `${key}-v1.sqlite`);

  if (createIndex) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  } else {
    try {
      await stat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return {
        files: await parseVault(vault),
        reused: 0,
        updated: 0,
        removed: 0,
      };
    }
  }

  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    db.exec(`
      CREATE TABLE IF NOT EXISTS notes (
        path TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        data BLOB NOT NULL
      ) STRICT
    `);
    const readVersion = db.prepare("PRAGMA data_version");
    const version = readVersion.get()?.data_version;
    const obsolete = new Set(
      db
        .prepare("SELECT path FROM notes")
        .all()
        .map((row) => row.path as string)
    );
    const readNote = db.prepare(
      "SELECT data FROM notes WHERE path = ? AND fingerprint = ?"
    );
    const updates: { path: string; fingerprint: string; data: Uint8Array }[] =
      [];
    let reused = 0;
    const files = await parseVault(vault, async (path, stats, read) => {
      if (extname(path) !== ".md") return read();
      obsolete.delete(path);
      const fingerprint = [
        stats.dev,
        stats.ino,
        stats.size,
        stats.mtimeMs,
        stats.ctimeMs,
      ].join(":");
      const row = readNote.get(path, fingerprint);
      if (row) {
        try {
          const note = deserialize(row.data as Uint8Array) as IndexedNote;
          const file = restoreNote(path, stats, note);
          reused++;
          return file;
        } catch {
          // Rebuild a note if its cached representation cannot be read.
        }
      }

      const source = await read();
      const file = source.file;
      const dataview = parseDataviewNote(source);
      const links = file.links;
      const embeds = file.embeds;
      file.setLinkResolver(() => links);
      file.setEmbedResolver(() => embeds);
      parsedDataviewNotes.set(source, dataview);
      const note: IndexedNote = {
        content: source.content,
        frontmatter: file.frontmatter,
        tags: file.tags,
        links,
        embeds,
        dataview,
      };
      updates.push({ path, fingerprint, data: serialize(note) });
      return source;
    });

    if (updates.length || obsolete.size) {
      db.exec("BEGIN IMMEDIATE");
      try {
        // Do not replace a snapshot published while this scan was in progress.
        if (readVersion.get()?.data_version === version) {
          const write = db.prepare(
            "INSERT OR REPLACE INTO notes (path, fingerprint, data) VALUES (?, ?, ?)"
          );
          const remove = db.prepare("DELETE FROM notes WHERE path = ?");
          for (const entry of updates)
            write.run(entry.path, entry.fingerprint, entry.data);
          for (const path of obsolete) remove.run(path);
        } else if (createIndex) {
          throw new Error(
            "Vault index changed during the scan. Run obaq index again."
          );
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }

    return { files, reused, updated: updates.length, removed: obsolete.size };
  } finally {
    db.close();
  }
}

function restoreNote(
  path: string,
  stats: { size: number; birthtime: Date; mtime: Date },
  note: IndexedNote
): ObsidianFile {
  const source = makeVaultNote(
    path,
    stats,
    note.content,
    note.frontmatter,
    note.tags
  );
  const links = note.links.map(({ path, display }) => new Link(path, display));
  const embeds = note.embeds.map(
    ({ path, display }) => new Link(path, display)
  );
  source.file.setLinkResolver(() => links);
  source.file.setEmbedResolver(() => embeds);
  parsedDataviewNotes.set(source, note.dataview);
  return source;
}

import { watch, type FSWatcher } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, normalize, sep } from "node:path";
import { indexVault } from "./vault-index.js";

export async function watchVault(
  vault: string,
  signal: AbortSignal,
  ready: () => void
) {
  const root = await realpath(vault);
  let pending: Set<string> | undefined = new Set();
  let failure: Error | undefined;
  let wake = () => {};
  const watchers = new Map<string, FSWatcher>();

  function closeWatch(path: string) {
    const watcher = watchers.get(path);
    watchers.delete(path);
    watcher?.close();
  }

  function watchDirectory(directory: string, recursive = false) {
    if (watchers.has(directory)) return;
    const watcher = watch(
      join(root, directory),
      { recursive },
      (event, filename) => {
        const path = filename
          ? normalize(join(directory, filename))
          : directory;
        if (!path || path === ".") {
          pending = undefined;
        } else if (
          !isAbsolute(path) &&
          path.split(sep).every((part) => !part.startsWith("."))
        ) {
          if (event === "rename" && watchers.has(path)) {
            // A moved or replaced directory needs new watches on its inodes.
            for (const key of watchers.keys()) {
              if (key === path || key.startsWith(path + sep)) closeWatch(key);
            }
          }
          pending?.add(path);
        }
        wake();
      }
    );
    watchers.set(directory, watcher);
    watcher.on("error", (error) => {
      failure = error;
      wake();
    });
    watcher.on("close", () => {
      if (watchers.get(directory) === watcher) {
        failure = new Error("Vault watcher stopped unexpectedly.");
        wake();
      }
    });
  }

  // Node's recursive watcher on Linux can stop reporting a file after an
  // atomic replacement. Watch its parent directory so new inodes stay visible.
  const beforeDirectory =
    process.platform === "linux" ? watchDirectory : undefined;
  const onAbort = () => wake();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    if (!beforeDirectory) watchDirectory("", true);
    // Register watches before opening each directory, then drain events
    // received while building the initial snapshot.
    await indexVault(root, undefined, beforeDirectory);
    let announced = false;
    while (!failure && !signal.aborted) {
      if (pending?.size === 0) {
        if (!announced) {
          announced = true;
          ready();
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      } else {
        const changes = pending;
        pending = new Set();
        await indexVault(root, changes, beforeDirectory);
      }
    }
    if (failure) throw failure;
  } finally {
    signal.removeEventListener("abort", onAbort);
    for (const directory of watchers.keys()) closeWatch(directory);
  }
}

import { watch } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, normalize, sep } from "node:path";
import { indexVault } from "./vault-index.js";

export async function watchVault(
  vault: string,
  signal: AbortSignal,
  ready: () => void
) {
  const root = await realpath(vault);
  let pending: Set<string> | undefined = new Set();
  let closed = false;
  let failure: Error | undefined;
  let wake = () => {};

  // Start watching before reconciling and keep receiving changes during writes.
  const watcher = watch(
    root,
    { recursive: true, signal },
    (_event, filename) => {
      const path = filename && normalize(filename);
      if (!path || path === ".") {
        pending = undefined;
      } else if (
        !isAbsolute(path) &&
        path.split(sep).every((part) => !part.startsWith("."))
      ) {
        pending?.add(path);
      }
      wake();
    }
  );
  watcher.on("error", (error) => {
    failure = error;
    wake();
  });
  watcher.on("close", () => {
    closed = true;
    wake();
  });

  try {
    await indexVault(root);
    let announced = false;
    while (!closed && !failure && !signal.aborted) {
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
        await indexVault(root, changes);
      }
    }

    if (failure) throw failure;
    if (!signal.aborted) throw new Error("Vault watcher stopped unexpectedly.");
  } finally {
    watcher.close();
  }
}

#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { dirname, extname, relative, resolve } from "node:path";
import { stdin } from "node:process";
import { load } from "js-yaml";
import { indexVault, loadVault } from "./vault-index.js";
import { watchVault } from "./vault-watch.js";
import { executeQuery } from "./query.js";
import { createDataviewRuntime, formatDataviewResult } from "./dataview.js";
import { findVaultRoot } from "./vault-finder.js";
import { replaceBaseCodeBlocks } from "./markdown.js";
import {
  formatResult,
  SUPPORTED_FORMATS,
  type OutputFormat,
} from "./output.js";
import type { BaseQuery, ObsidianFile, QueryLanguage } from "./types.js";

const languages = ["bases", "dataviewjs"] as const;

async function main(args: string[]) {
  const [command, ...rest] = args;
  if (command === "index" || command === "watch")
    return runIndexCommand(command, rest);
  const queryArgs = command === "run" ? rest : args;

  let values: {
    d?: string;
    directory?: string;
    e?: string;
    eval?: string;
    l?: string;
    language?: string;
    f?: string;
    format?: string;
    "title-width"?: string;
    update?: boolean;
    t?: string;
    this?: string;
    v?: string;
    view?: string;
    version?: boolean;
    h?: boolean;
    help?: boolean;
  };
  let positionals: string[];
  let version = "unknown";
  try {
    version = await readPackageVersion();
  } catch (error) {
    console.error(
      `Warning: unable to read package version: ${error instanceof Error ? error.message : error}`
    );
  }
  try {
    ({ values, positionals } = parseArgs({
      args: queryArgs,
      options: {
        d: { type: "string" },
        directory: { type: "string" },
        e: { type: "string" },
        eval: { type: "string" },
        l: { type: "string" },
        language: { type: "string" },
        f: { type: "string" },
        format: { type: "string" },
        "title-width": { type: "string" },
        update: { type: "boolean" },
        t: { type: "string" },
        this: { type: "string" },
        v: { type: "string" },
        view: { type: "string" },
        version: { type: "boolean" },
        h: { type: "boolean" },
        help: { type: "boolean" },
      },
      allowPositionals: true,
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    printHelp(version);
    process.exit(1);
  }

  if (values.version) {
    console.log(version);
    process.exit(0);
  }

  if (values.h || values.help) {
    printHelp(version);
    process.exit(0);
  }

  const vaultDir = values.d || values.directory;
  const querySource = values.e ?? values.eval;
  const markdownPath = positionals[0];
  const formatOverride = (values.f || values.format) as
    OutputFormat | undefined;
  const titleWidth = values["title-width"] ?? "markup";
  const thisPath = values.t || values.this;
  const viewName = values.v || values.view;

  if (querySource === undefined && !markdownPath) {
    printHelp(version);
    process.exit(1);
  }

  if (querySource !== undefined && markdownPath) {
    console.error(
      "Error: you can only specify either -e/--eval or a Markdown file."
    );
    process.exit(1);
  }

  if (positionals.length > 1) {
    console.error("Error: only one Markdown file may be specified.");
    process.exit(1);
  }

  if (titleWidth !== "markup" && titleWidth !== "title") {
    console.error("Error: --title-width must be 'markup' or 'title'.");
    process.exit(1);
  }

  const markdownDir =
    markdownPath === "-"
      ? process.cwd()
      : markdownPath
        ? dirname(resolve(markdownPath))
        : process.cwd();

  const startDir = vaultDir ? resolve(vaultDir) : markdownDir;
  const resolvedDir = await findVaultRoot(startDir);

  if (formatOverride && !SUPPORTED_FORMATS.includes(formatOverride)) {
    console.error(
      `Error: format must be one of: ${SUPPORTED_FORMATS.join(", ")}`
    );
    process.exit(1);
  }

  try {
    const enabled = parseLanguages(values.l ?? values.language);
    const query =
      querySource === undefined
        ? undefined
        : await readEvalQuery(querySource, enabled);
    const markdownInput =
      markdownPath === "-"
        ? await readStdin()
        : markdownPath
          ? await readFile(markdownPath, "utf-8")
          : "";
    const files = await loadVault(resolvedDir, values.update);
    const thisFile =
      markdownPath && markdownPath !== "-"
        ? findThisFile(files, resolvedDir, markdownPath)
        : thisPath
          ? resolveThisFile(files, resolvedDir, thisPath)
          : undefined;
    if (query?.language === "dataviewjs") {
      const runtime = createDataviewRuntime({
        files,
        vaultRoot: resolvedDir,
        thisFile,
        titleWidth,
      });
      const output = await runtime.execute(query.source, query.filename);
      console.log(
        formatDataviewResult(output, formatOverride ?? "markdown", {
          titleWidth,
        })
      );
    } else if (query?.language === "bases") {
      const result = executeQuery(files, query.value, thisFile, viewName);
      console.log(
        formatResult(result, formatOverride ?? "json", { titleWidth })
      );
    } else {
      const output = await replaceBaseCodeBlocks(markdownInput, {
        files,
        format: formatOverride ?? "markdown",
        baseDir: markdownDir,
        thisFile,
        titleWidth,
        vaultRoot: resolvedDir,
        languages: enabled,
        filename: markdownPath === "-" ? "<stdin>" : markdownPath,
        view: viewName,
        readStdin: markdownPath === "-" ? undefined : readStdin,
      });
      console.log(output);
    }
  } catch (error) {
    console.error("Error:", error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

async function runIndexCommand(command: "index" | "watch", args: string[]) {
  try {
    const { values } = parseArgs({
      args,
      options: {
        directory: { type: "string", short: "d" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(`Usage: obaq ${command} [-d VAULT_DIR]`);
      return;
    }
    const root = await findVaultRoot(
      resolve(values.directory ?? process.cwd())
    );
    if (command === "watch") {
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      try {
        await watchVault(root, controller.signal, () =>
          console.log(`Watching vault: ${root}`)
        );
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
      return;
    }
    const { reused, updated, removed } = await indexVault(root);
    console.log(
      `Vault index: ${updated} updated, ${reused} unchanged, ${removed} removed`
    );
  } catch (error) {
    console.error("Error:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

function parseLanguages(input: string | undefined): ReadonlySet<QueryLanguage> {
  if (input === undefined) return new Set(languages);
  const enabled = new Set<QueryLanguage>();
  for (const name of input.split(",").map((name) => name.trim())) {
    if (name !== "bases" && name !== "dataviewjs") {
      throw new Error(
        "--language must contain bases, dataviewjs, or both (comma-separated)."
      );
    }
    enabled.add(name);
  }
  return enabled;
}

type EvalQuery =
  | { language: "bases"; value: BaseQuery }
  | { language: "dataviewjs"; source: string; filename?: string };

async function readEvalQuery(
  argument: string,
  enabled: ReadonlySet<QueryLanguage>
): Promise<EvalQuery> {
  const path = argument.startsWith("@") ? argument.slice(1) : undefined;
  const source =
    path === "-"
      ? await readStdin()
      : path === undefined
        ? argument
        : await readFile(resolve(path), "utf-8");
  const extension = extname(path ?? "").toLowerCase();
  const language = [".base", ".yaml", ".yml"].includes(extension)
    ? "bases"
    : [".dvjs", ".js"].includes(extension)
      ? "dataviewjs"
      : enabled.size === 1
        ? [...enabled][0]
        : undefined;
  if (language && !enabled.has(language)) {
    throw new Error(
      `The query language ${language} is disabled by --language.`
    );
  }
  if (language === "bases") {
    const value = load(source) ?? {};
    if (!isMapping(value))
      throw new Error("A Bases query must be a YAML mapping.");
    return { language, value };
  }
  if (!language) {
    let value: unknown;
    try {
      value = load(source) ?? {};
    } catch {
      // A script with JavaScript syntax can fail to parse as YAML.
    }
    if (
      isMapping(value) &&
      Object.keys(value).every((key) => /^[a-zA-Z_]\w*$/.test(key))
    ) {
      return { language: "bases", value };
    }
  }
  return {
    language: "dataviewjs",
    source,
    filename: path === "-" ? "<stdin>" : path,
  };
}

function isMapping(value: unknown): value is BaseQuery {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function findThisFile(
  files: ObsidianFile[],
  vaultRoot: string,
  markdownPath: string
): ObsidianFile | undefined {
  const relPath = relative(vaultRoot, resolve(markdownPath)).replace(
    /\\/g,
    "/"
  );
  return files.find((file) => file.file.path === relPath);
}

function resolveThisFile(
  files: ObsidianFile[],
  vaultRoot: string,
  thisPath: string
): ObsidianFile {
  const relPath = relative(vaultRoot, resolve(thisPath)).replace(/\\/g, "/");
  const file = files.find((item) => item.file.path === relPath);
  if (!file) {
    throw new Error(`Unable to resolve --this file: ${thisPath}`);
  }
  return file;
}

function printHelp(version: string) {
  const formats = SUPPORTED_FORMATS.join("|");
  console.log(`obaq version ${version}

Usage: obaq [run] [options] (-e QUERY | PATH.md)
       obaq index [-d VAULT_DIR]
       obaq watch [-d VAULT_DIR]

Options:
  -d, --directory VAULT_DIR   Vault directory (defaults to cwd and auto-detects)
  -e, --eval QUERY            Query text or @FILE (use @- for stdin)
  -l, --language LANGS        Enabled languages (default: bases,dataviewjs)
  -f, --format FORMAT         Output format: ${formats}
      --title-width MODE      Table width: markup|title (default: markup)
      --update                Update the vault index before running the query
  -t, --this PATH             Use PATH as the "this" file context
  -v, --view NAME             Use the named view from the base
      --version               Show version
  -h, --help                  Show this help

Notes:
  - Run is the default command when omitted.
  - Specify either -e/--eval or a Markdown file, not both.
  - Use "-" as PATH.md to read Markdown from stdin.
  - DataviewJS executes JavaScript. Use only trusted input or select -l bases.
`);
}

async function readPackageVersion(): Promise<string> {
  const packageUrl = new URL("../package.json", import.meta.url);
  const contents = await readFile(packageUrl, "utf-8");
  const data = JSON.parse(contents) as { version?: string };
  return data.version ?? "unknown";
}

main(process.argv.slice(2));

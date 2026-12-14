import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { createContext, Script } from "node:vm";
import * as luxon from "luxon";
import { DataArray, compareValues } from "./data-array.js";
import {
  DataviewIndex,
  DataviewLink,
  dataviewDate,
  parseDataviewLink,
  type DataviewTask,
} from "./dataview-index.js";
import { parseDataviewSource } from "./dataview-source.js";
import { Link, parseDuration } from "./functions.js";
import {
  formatResult,
  type FormatOptions,
  type OutputFormat,
} from "./output.js";
import type { ObsidianFile, QueryResult } from "./types.js";

export type DataviewOutput =
  | { type: "table"; headers: string[]; rows: unknown[][] }
  | { type: "list"; values: unknown[] }
  | { type: "taskList"; tasks: DataviewTask[]; groupByFile: boolean }
  | { type: "element"; tag: string; value: unknown };

export interface DataviewOptions extends FormatOptions {
  files: ObsidianFile[];
  vaultRoot: string;
  thisFile?: ObsidianFile;
}

export function createDataviewRuntime(options: DataviewOptions) {
  const index = new DataviewIndex(options.files);
  const origin = options.thisFile?.file.path;
  const current =
    origin === undefined ? undefined : index.pagesByPath.get(origin);

  async function readVaultFile(path: string) {
    const root = await realpath(options.vaultRoot);
    const candidate = resolve(root, path);
    assertVaultPath(root, candidate, path);
    const actual = await realpath(candidate);
    assertVaultPath(root, actual, path);
    return readFile(actual, "utf-8");
  }

  return {
    async execute(source: string, filename = origin ?? "dataviewjs") {
      const output: DataviewOutput[] = [];

      async function run(script: string, name: string, input?: unknown) {
        const globals = createContext({ dv, input });
        try {
          const compiled = new Script(`(async () => {\n${script}\n})()`, {
            filename: name,
            lineOffset: -1,
          });
          await compiled.runInContext(globals, { timeout: 1000 });
        } catch (error) {
          throw new Error(`${name}: ${String(error)}`, { cause: error });
        }
      }

      function element(tag: string, value: unknown) {
        output.push({ type: "element", tag, value });
      }

      function table(
        headers: Iterable<string>,
        rows: Iterable<Iterable<unknown>>
      ) {
        return {
          type: "table" as const,
          headers: [...headers].map(String),
          rows: [...rows].map((row) => [...row]),
        };
      }

      function pages(source = "") {
        return new DataArray(
          index.pages.filter(parseDataviewSource(source, index, origin))
        );
      }

      const dv = {
        current: () => current,
        page: (path: string | DataviewLink) => index.page(path, origin),
        pages,
        pagePaths: (source?: string) =>
          pages(source).map((page) => page.file.path),
        array: <T>(value: T | T[] | DataArray<T>) =>
          value instanceof DataArray
            ? value
            : new DataArray(Array.isArray(value) ? [...value] : [value]),
        isArray: (value: unknown) =>
          Array.isArray(value) || value instanceof DataArray,
        fileLink: (path: string, embed = false, display?: string) =>
          new DataviewLink(path, embed, display),
        sectionLink: (
          path: string,
          section: string,
          embed = false,
          display?: string
        ) => new DataviewLink(path, embed, display, "header", section),
        blockLink: (
          path: string,
          block: string,
          embed = false,
          display?: string
        ) => new DataviewLink(path, embed, display, "block", block),
        date: dataviewDate,
        duration: dataviewDuration,
        luxon,
        compare: compareValues,
        equal: (left: unknown, right: unknown) =>
          compareValues(left, right) === 0,
        parse: (value: string) =>
          parseDataviewLink(value) ??
          dataviewDate(value) ??
          dataviewDuration(value) ??
          value,
        el: element,
        header(level: number, value: unknown) {
          if (!Number.isInteger(level) || level < 1 || level > 6) {
            throw new RangeError("dv.header level must be between 1 and 6.");
          }
          element(`h${level}`, value);
        },
        paragraph: (value: unknown) => element("p", value),
        span: (value: unknown) => element("span", value),
        list: (values: Iterable<unknown>) =>
          output.push({ type: "list", values: [...values] }),
        table: (headers: Iterable<string>, rows: Iterable<Iterable<unknown>>) =>
          output.push(table(headers, rows)),
        taskList: (tasks: Iterable<DataviewTask>, groupByFile = true) =>
          output.push({ type: "taskList", tasks: [...tasks], groupByFile }),
        markdownList: (values: Iterable<unknown>) => renderList(values),
        markdownTable: (
          headers: Iterable<string>,
          rows: Iterable<Iterable<unknown>>
        ) => renderTable(table(headers, rows), "markdown", options),
        markdownTaskList: (tasks: Iterable<DataviewTask>) =>
          renderTasks([...tasks], false),
        executeJs: (script: string) => run(script, `${filename}:dv.executeJs`),
        async view(path: string, input?: unknown) {
          for (const base of [path, posix.join("scripts", path)]) {
            const candidates = base.endsWith(".js")
              ? [base]
              : [base + ".js", posix.join(base, "view.js")];
            for (const candidate of candidates) {
              let script: string;
              try {
                script = await readVaultFile(candidate);
              } catch (error) {
                if (isMissing(error)) continue;
                throw error;
              }
              await run(script, candidate, input);
              return;
            }
          }
          throw new Error(`Dataview view not found: ${path}`);
        },
        io: {
          normalize: (path: string | DataviewLink, originFile = origin) =>
            index.normalize(path, originFile),
          async load(path: string | DataviewLink, originFile = origin) {
            try {
              return await readVaultFile(index.normalize(path, originFile));
            } catch (error) {
              if (isMissing(error)) return undefined;
              throw error;
            }
          },
        },
      };

      await run(source, filename);
      return output;
    },
  };
}

function isMissing(error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR";
}

function assertVaultPath(root: string, candidate: string, path: string) {
  const rel = relative(root, candidate);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
    throw new Error(`Dataview path is outside the vault: ${path}`);
  }
}

function dataviewDuration(value: unknown): luxon.Duration | null {
  if (luxon.Duration.isDuration(value)) return value.isValid ? value : null;
  if (typeof value !== "string") return null;
  if (/^[+-]?P/.test(value)) {
    const duration = luxon.Duration.fromISO(value);
    return duration.isValid ? duration : null;
  }
  const amount = parseDuration(value);
  return amount
    ? luxon.Duration.fromObject({ [amount.unit]: amount.value })
    : null;
}

export function formatDataviewResult(
  output: DataviewOutput[],
  format: OutputFormat,
  options: FormatOptions = {}
): string {
  if (format === "json") return JSON.stringify(output, null, 2);
  if (format === "csv") {
    const [first] = output;
    if (output.length === 0) return "";
    if (output.length !== 1 || first.type !== "table") {
      throw new Error(
        "DataviewJS CSV output requires a single dv.table() call."
      );
    }
    return renderTable(first, format, options);
  }

  return output
    .map((entry) => {
      switch (entry.type) {
        case "table":
          return renderTable(entry, format, options);
        case "list":
          return renderList(entry.values);
        case "taskList":
          return renderTasks(entry.tasks, entry.groupByFile);
        case "element": {
          const heading = /^h([1-6])$/.exec(entry.tag);
          return (
            (heading ? "#".repeat(Number(heading[1])) + " " : "") +
            renderValue(entry.value)
          );
        }
      }
    })
    .filter(Boolean)
    .join("\n\n");
}

function renderTable(
  table: Extract<DataviewOutput, { type: "table" }>,
  format: OutputFormat,
  options: FormatOptions
) {
  const columns = table.headers.map((displayName, index) => ({
    id: String(index),
    displayName,
  }));
  const rows = table.rows.map((row) =>
    Object.fromEntries(
      columns.map(({ id }, index) => {
        const value = row[index];
        if (value instanceof DataviewLink && format !== "csv")
          return [id, value];
        if (typeof value === "number" || typeof value === "boolean")
          return [id, value];
        return [
          id,
          renderValue(value).replace(/\r?\n/g, format === "csv" ? "\n" : " "),
        ];
      })
    )
  );
  const result: QueryResult = { columns, rows };
  return columns.length
    ? formatResult(result, format, { ...options, escapeWikiLinkPipes: true })
    : "";
}

function renderValue(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value) || value instanceof DataArray) {
    return [...value].map(renderValue).join(", ");
  }
  if (value instanceof Link) return value.toString();
  if (luxon.DateTime.isDateTime(value)) return value.toISO() ?? "";
  if (luxon.Duration.isDuration(value)) return value.toHuman();
  if (typeof value === "object") return JSON.stringify(value) ?? "";
  return String(value);
}

function renderList(values: Iterable<unknown>) {
  return [...values]
    .map((value) => "- " + indentLines(renderValue(value), "  "))
    .join("\n");
}

function renderTasks(tasks: DataviewTask[], groupByFile: boolean) {
  const selected = new Set(tasks);
  const childTasks = new Set(tasks.flatMap((task) => task.children));
  const render = (task: DataviewTask): string => {
    const item = `- [${task.status}] ${indentLines(task.text, "  ")}`;
    const children = task.children.filter((child) => selected.has(child));
    if (!children.length) return item;
    return item + "\n  " + indentLines(children.map(render).join("\n"), "  ");
  };
  const roots = tasks.filter((task) => !childTasks.has(task));
  if (!groupByFile) return roots.map(render).join("\n");

  const groups = new Map<string, DataviewTask[]>();
  for (const task of roots) {
    const group = groups.get(task.path) ?? [];
    group.push(task);
    groups.set(task.path, group);
  }
  return [...groups.values()]
    .map((group) => `### ${group[0].link}\n\n${group.map(render).join("\n")}`)
    .join("\n\n");
}

function indentLines(value: string, prefix: string) {
  return value.replace(/\n/g, "\n" + prefix);
}

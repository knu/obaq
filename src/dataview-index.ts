import { posix } from "node:path";
import { types } from "node:util";
import { DateTime } from "luxon";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Root, RootContent, ListItem, PhrasingContent } from "mdast";
import { Link } from "./functions.js";
import { DataArray } from "./data-array.js";
import type { ObsidianFile } from "./types.js";

export class DataviewLink extends Link {
  constructor(
    path: string,
    public embed = false,
    display?: string,
    public type: "file" | "header" | "block" = "file",
    public subpath?: string
  ) {
    super(path, display);
  }

  override get markdownPath() {
    return this.withAnchor(this.path.replace(/\.md$/i, ""));
  }

  override get isEmbed() {
    return this.embed;
  }

  valueOf() {
    return this.withAnchor(this.path);
  }

  markdown() {
    return this.toString();
  }

  private withAnchor(path: string) {
    if (this.subpath === undefined) return path;
    return path + (this.type === "block" ? "#^" : "#") + this.subpath;
  }
}

export function parseDataviewLink(value: string): DataviewLink | undefined {
  const match = /^(!)?\[\[([^|\]]*)(?:\|([^\]]*))?\]\]$/.exec(value);
  if (!match) return undefined;
  return linkWithAnchor(match[2], Boolean(match[1]), match[3]);
}

function linkWithAnchor(target: string, embed = false, display?: string) {
  const anchor = target.indexOf("#");
  if (anchor < 0) return new DataviewLink(target, embed, display);
  const path = target.slice(0, anchor);
  const subpath = target.slice(anchor + 1);
  return subpath.startsWith("^")
    ? new DataviewLink(path, embed, display, "block", subpath.slice(1))
    : new DataviewLink(path, embed, display, "header", subpath);
}

export interface DataviewTask {
  text: string;
  path: string;
  link: DataviewLink;
  section: DataviewLink;
  due?: DateTime;
  status: string;
  checked: boolean;
  completed: boolean;
  fullyCompleted: boolean;
  children: DataviewTask[];
}

interface TaskSection {
  heading: string;
}

interface ParsedTask {
  text: string;
  status: string;
  section?: TaskSection;
  due?: string;
  children: ParsedTask[];
}

interface ParsedNote {
  fields: Map<string, string[]>;
  tasks: ParsedTask[];
}

export const parsedDataviewNotes = new WeakMap<ObsidianFile, ParsedNote>();

export function parseDataviewNote(note: ObsidianFile): ParsedNote {
  const fields = new Map<string, string[]>();
  const tasks: ParsedTask[] = [];
  collectNoteData(fromMarkdown(note.content), note.content, fields, tasks);
  return { fields, tasks };
}

interface DataviewFile {
  path: string;
  folder: string;
  name: string;
  ext: string;
  size: number;
  link: DataviewLink;
  ctime: DateTime;
  mtime: DateTime;
  cday: DateTime;
  mday: DateTime;
  day?: DateTime;
  tags: DataArray<string>;
  etags: DataArray<string>;
  aliases: DataArray<string>;
  frontmatter: Record<string, unknown>;
  inlinks: DataArray<DataviewLink>;
  outlinks: DataArray<DataviewLink>;
  tasks: DataArray<DataviewTask>;
}

export interface DataviewPage {
  file: DataviewFile;
  [key: string]: unknown;
}

const datePattern = /\d{4}-\d{2}-\d{2}/;

export function dataviewDate(value: unknown): DateTime | null {
  if (DateTime.isDateTime(value)) return value.isValid ? value : null;
  if (types.isDate(value)) return dataviewDate(DateTime.fromJSDate(value));
  if (value instanceof DataviewLink) {
    return dataviewDate(posix.basename(value.path).match(datePattern)?.[0]);
  }
  if (typeof value !== "string") return null;
  const link = parseDataviewLink(value);
  if (link) return dataviewDate(link);
  return dataviewDate(DateTime.fromISO(value));
}

function metadataValue(
  value: unknown,
  seen = new WeakMap<object, unknown>()
): unknown {
  if (value instanceof Date) return dataviewDate(value);
  if (typeof value === "string") {
    return (
      parseDataviewLink(value) ??
      (/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)
        ? (dataviewDate(value) ?? value)
        : value)
    );
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return seen.get(value);
    if (Array.isArray(value)) {
      const list: unknown[] = [];
      seen.set(value, list);
      for (const item of value) list.push(metadataValue(item, seen));
      return list;
    }
    const fields = Object.create(null) as Record<string, unknown>;
    seen.set(value, fields);
    for (const [key, item] of Object.entries(value))
      fields[key] = metadataValue(item, seen);
    return fields;
  }
  return value;
}

function inlineValue(text: string) {
  if (/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?)$/.test(text)) {
    return JSON.parse(text) as unknown;
  }
  return metadataValue(text);
}

function collectNoteData(
  node: Root | RootContent,
  content: string,
  fields: Map<string, string[]>,
  tasks: ParsedTask[],
  section?: TaskSection
): ParsedTask[] {
  if (node.type === "listItem") {
    const position = tasks.length;
    const children = node.children.flatMap((child) =>
      collectNoteData(child, content, fields, tasks, section)
    );
    const task = readTask(node, content, section, children);
    if (!task) return children;
    tasks.splice(position, 0, task);
    return [task];
  }
  if (node.type === "paragraph") {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return [];
    for (const line of content.slice(start, end).split(/\r?\n/)) {
      const field =
        /^[ \t]*([\p{L}\p{N}_-][\p{L}\p{N}_ -]*?)::[ \t]*(.*)$/u.exec(line);
      if (!field) continue;
      const name = field[1].trim();
      const entries = fields.get(name) ?? [];
      entries.push(field[2].trim());
      fields.set(name, entries);
    }
    return [];
  }
  if (
    node.type !== "root" &&
    node.type !== "list" &&
    node.type !== "blockquote"
  ) {
    return [];
  }
  let currentSection = section;
  return node.children.flatMap((child) => {
    if (child.type === "heading") {
      currentSection = { heading: child.children.map(headingText).join("") };
      return [];
    }
    return collectNoteData(child, content, fields, tasks, currentSection);
  });
}

function headingText(node: PhrasingContent): string {
  if ("children" in node) return node.children.map(headingText).join("");
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  return "alt" in node ? (node.alt ?? "") : "";
}

function readTask(
  node: ListItem,
  content: string,
  section: TaskSection | undefined,
  children: ParsedTask[]
): ParsedTask | undefined {
  const first = node.children[0];
  const start = first?.position?.start.offset;
  const end = first?.position?.end.offset;
  if (first?.type !== "paragraph" || start === undefined || end === undefined)
    return;
  const match = /^\[([^\]\r\n])\](?:[ \t]+|$)([\s\S]*)$/.exec(
    content.slice(start, end)
  );
  if (!match) return;
  const [, status, text] = match;
  const annotation =
    /\[due::\s*(\d{4}-\d{2}-\d{2})\s*\]|\(due::\s*(\d{4}-\d{2}-\d{2})\s*\)/i.exec(
      text
    );
  const shorthand = /(?:📅|🗓️?)\s*(\d{4}-\d{2}-\d{2})(?!\d)/u.exec(text);
  return {
    text,
    status,
    section,
    due: annotation?.[1] ?? annotation?.[2] ?? shorthand?.[1],
    children,
  };
}

function makePage(note: ObsidianFile): DataviewPage {
  const file = note.file;
  const link = new DataviewLink(file.path);
  const parsed = parsedDataviewNotes.get(note) ?? parseDataviewNote(note);
  const tasksBySource = new Map<ParsedTask, DataviewTask>();
  const sections = new Map<TaskSection, DataviewLink>();
  function makeTask(source: ParsedTask): DataviewTask {
    const cached = tasksBySource.get(source);
    if (cached) return cached;
    const { text, status, section: taskSection, due } = source;
    const completed = status.toLowerCase() === "x";
    const children = source.children.map(makeTask);
    let section = link;
    if (taskSection) {
      section =
        sections.get(taskSection) ??
        new DataviewLink(
          file.path,
          false,
          undefined,
          "header",
          taskSection.heading
        );
      sections.set(taskSection, section);
    }
    const task = {
      text,
      status,
      checked: status !== " ",
      completed,
      fullyCompleted:
        completed && children.every((child) => child.fullyCompleted),
      path: file.path,
      link,
      section,
      due: dataviewDate(due) ?? undefined,
      children,
    };
    tasksBySource.set(source, task);
    return task;
  }
  const tasks = parsed.tasks.map(makeTask);
  const frontmatter = metadataValue(file.frontmatter) as Record<
    string,
    unknown
  >;
  const properties = Object.entries(frontmatter);
  for (const [key, rawValues] of parsed.fields) {
    const values = rawValues.map(inlineValue);
    const all = Object.hasOwn(frontmatter, key)
      ? [frontmatter[key], ...values]
      : values;
    properties.push([key, all.length === 1 ? all[0] : all]);
  }
  const normalized = properties.map(([key, value]) => [
    key.trim().toLowerCase().replace(/\s+/g, "-"),
    value,
  ]);
  const tags = file.tags.map((tag) => "#" + tag);
  const expandedTags = tags.flatMap((tag) => {
    const parts = tag.split("/");
    return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
  });
  const aliases = [frontmatter.aliases, frontmatter.alias]
    .flat()
    .filter((alias): alias is string => typeof alias === "string");
  const ctime = DateTime.fromJSDate(file.ctime);
  const mtime = DateTime.fromJSDate(file.mtime);
  return {
    ...Object.fromEntries(normalized),
    ...Object.fromEntries(properties),
    file: {
      path: file.path,
      folder: file.folder,
      name: file.name,
      ext: file.ext,
      size: file.size,
      link,
      ctime,
      mtime,
      cday: ctime.startOf("day"),
      mday: mtime.startOf("day"),
      day: dataviewDate(frontmatter.date) ?? dataviewDate(link) ?? undefined,
      tags: new DataArray([...new Set(expandedTags)]),
      etags: new DataArray(tags),
      aliases: new DataArray(aliases),
      frontmatter,
      inlinks: new DataArray([]),
      outlinks: new DataArray([]),
      tasks: new DataArray(tasks),
    },
  };
}

function propertyLinks(
  value: unknown,
  seen = new WeakSet<object>()
): DataviewLink[] {
  if (value instanceof DataviewLink) return [value];
  if (value && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    if (Array.isArray(value) || Object.getPrototypeOf(value) === null) {
      return Object.values(value).flatMap((item) => propertyLinks(item, seen));
    }
  }
  return [];
}

export class DataviewIndex {
  readonly pages: DataviewPage[];
  readonly pagesByPath: Map<string, DataviewPage>;
  readonly folders = new Set<string>();
  private readonly filePaths: Set<string>;
  private readonly pathsByName = new Map<string, string[]>();

  constructor(files: ObsidianFile[]) {
    this.filePaths = new Set(files.map(({ file }) => file.path));
    for (const { file } of files) {
      for (const key of new Set([posix.basename(file.path), file.name])) {
        const paths = this.pathsByName.get(key) ?? [];
        paths.push(file.path);
        this.pathsByName.set(key, paths);
      }
      for (
        let folder = file.folder;
        folder && folder !== ".";
        folder = posix.dirname(folder)
      ) {
        this.folders.add(folder);
      }
    }
    const notes = files.filter(({ file }) => file.ext === "md");
    this.pages = notes.map(makePage);
    this.pagesByPath = new Map(
      this.pages.map((page) => [page.file.path, page])
    );

    const backlinks = new Map<string, DataviewLink[]>();
    for (const [index, page] of this.pages.entries()) {
      const file = notes[index].file;
      const links = [
        ...file.links.map((link) =>
          linkWithAnchor(link.path, false, link.display)
        ),
        ...file.embeds.map((link) =>
          linkWithAnchor(link.path, true, link.display)
        ),
        ...propertyLinks(page.file.frontmatter),
      ];
      const outgoing = new Map<string, DataviewLink>();
      const targets = new Set<string>();
      for (const link of links) {
        if (/^[a-z][a-z\d+.-]*:/i.test(link.path)) continue;
        const path = this.normalize(link, page.file.path);
        const resolved = new DataviewLink(
          path,
          link.embed,
          link.display,
          link.type,
          link.subpath
        );
        outgoing.set(resolved.valueOf(), resolved);
        if (!targets.has(path)) {
          targets.add(path);
          const incoming = backlinks.get(path) ?? [];
          incoming.push(page.file.link);
          backlinks.set(path, incoming);
        }
      }
      page.file.outlinks = new DataArray([...outgoing.values()]);
    }
    for (const page of this.pages) {
      page.file.inlinks = new DataArray(backlinks.get(page.file.path) ?? []);
    }
  }

  page(value: string | DataviewLink, origin?: string) {
    return this.pagesByPath.get(this.normalize(value, origin));
  }

  normalize(value: string | DataviewLink, origin?: string) {
    const path =
      value instanceof DataviewLink
        ? value.path
        : (parseDataviewLink(value) ?? linkWithAnchor(value)).path;
    if (!path) return origin ?? "";
    const absolute = path.startsWith("/");
    const rootPath = posix.normalize(path.replace(/^\/+/, ""));
    const localPath = posix.normalize(
      posix.join(origin ? posix.dirname(origin) : "", rootPath)
    );
    const candidates = absolute ? [rootPath] : [localPath, rootPath];
    for (const candidate of candidates) {
      if (this.filePaths.has(candidate)) return candidate;
      if (this.filePaths.has(candidate + ".md")) return candidate + ".md";
    }
    if (!absolute && !path.includes("/")) {
      const basename = this.pathsByName.get(path)?.[0];
      if (basename) return basename;
    }
    return absolute ? rootPath : localPath;
  }
}

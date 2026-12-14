import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { load } from "js-yaml";
import { remark } from "remark";
import remarkParse from "remark-parse";
import type { Nodes } from "mdast";
import { createDataviewRuntime, formatDataviewResult } from "./dataview.js";
import { executeQuery } from "./query.js";
import { formatResult, type OutputFormat } from "./output.js";
import type { BaseQuery, ObsidianFile, QueryLanguage } from "./types.js";

interface ReplaceOptions {
  files: ObsidianFile[];
  format: OutputFormat;
  baseDir: string;
  thisFile?: ObsidianFile;
  view?: string;
  titleWidth?: "markup" | "title";
  readStdin?: () => Promise<string>;
  readFile?: (path: string) => Promise<string>;
  vaultRoot?: string;
  languages?: ReadonlySet<QueryLanguage>;
  filename?: string;
}

export async function replaceBaseCodeBlocks(
  markdown: string,
  options: ReplaceOptions
): Promise<string> {
  const fileReader =
    options.readFile ?? ((path: string) => readFile(path, "utf-8"));
  const frontmatterEnd = detectFrontmatterEnd(markdown) ?? 0;
  const source =
    markdown.slice(0, frontmatterEnd).replace(/[^\r\n]/g, " ") +
    markdown.slice(frontmatterEnd);
  const tree = remark().use(remarkParse).parse(source);
  const blocks = collectQueryBlocks(
    tree,
    options.languages ?? new Set<QueryLanguage>(["bases"])
  );
  const lineOffsets = buildLineOffsets(markdown);
  const replacements: { start: number; end: number; rendered: string }[] = [];
  let dataview: ReturnType<typeof createDataviewRuntime> | undefined;
  for (const block of blocks) {
    const start = getOffset(block.start, lineOffsets);
    const end = getOffset(block.end, lineOffsets);
    let result: string;
    if (block.lang === "dataviewjs") {
      dataview ??= createDataviewRuntime({
        ...options,
        vaultRoot: options.vaultRoot ?? options.baseDir,
      });
      const filename =
        options.filename ?? options.thisFile?.file.path ?? "<markdown>";
      const output = await dataview.execute(
        block.content,
        `${filename}:${block.start.line}`
      );
      result = formatDataviewResult(output, options.format, options);
    } else {
      const queryYaml = await resolveQuerySource(block.content, {
        baseDir: options.baseDir,
        readFile: fileReader,
        readStdin: options.readStdin,
      });
      const query = load(queryYaml) as BaseQuery;
      const queryResult = executeQuery(
        options.files,
        query,
        options.thisFile,
        options.view
      );
      result = formatResult(queryResult, options.format, options);
    }
    const markdownFormat =
      options.format === "md" || options.format === "markdown";
    let rendered =
      markdownFormat || !result ? result : wrapFenced(result, options.format);
    if (block.lang === "dataviewjs") {
      const lineStart = lineOffsets[block.start.line - 1];
      const prefix = markdown.slice(lineStart, start).replace(/[^\s>]/g, " ");
      const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
      rendered = rendered.replace(/\n/g, newline + prefix);
    }
    replacements.push({ start, end, rendered });
  }
  return applyReplacements(markdown, replacements);
}

async function resolveQuerySource(
  source: string,
  options: {
    baseDir: string;
    readFile: (path: string) => Promise<string>;
    readStdin?: () => Promise<string>;
  }
): Promise<string> {
  const trimmed = source.trim();
  if (!trimmed.startsWith("@") || trimmed.includes("\n")) {
    return source;
  }

  const ref = trimmed.slice(1).trim();
  if (ref === "-") {
    if (!options.readStdin) {
      throw new Error("Query reference @- is unavailable in this mode.");
    }
    return options.readStdin();
  }

  const filePath = resolve(options.baseDir, ref);
  return options.readFile(filePath);
}

function collectQueryBlocks(
  node: Nodes,
  languages: ReadonlySet<QueryLanguage>
) {
  const blocks: {
    lang: "base" | "dataviewjs";
    start: Position;
    end: Position;
    content: string;
  }[] = [];

  function visit(child: Nodes) {
    if (
      child.type === "code" &&
      child.position &&
      ((child.lang === "base" && languages.has("bases")) ||
        (child.lang === "dataviewjs" && languages.has("dataviewjs")))
    ) {
      blocks.push({
        lang: child.lang,
        start: child.position.start,
        end: child.position.end,
        content: child.value ?? "",
      });
    } else if ("children" in child) {
      child.children.forEach(visit);
    }
  }
  visit(node);
  return blocks;
}

type Position = { line: number; column: number; offset?: number };

function buildLineOffsets(text: string): number[] {
  const offsets = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      offsets.push(i + 1);
    }
  }
  return offsets;
}

function getOffset(pos: Position, lineOffsets: number[]): number {
  if (typeof pos.offset === "number") return pos.offset;
  const lineIndex = Math.max(pos.line - 1, 0);
  const lineOffset = lineOffsets[lineIndex] ?? 0;
  return lineOffset + Math.max(pos.column - 1, 0);
}

function applyReplacements(
  text: string,
  replacements: { start: number; end: number; rendered: string }[]
): string {
  const sorted = [...replacements].sort((a, b) => b.start - a.start);
  let output = text;
  for (const replacement of sorted) {
    output =
      output.slice(0, replacement.start) +
      replacement.rendered +
      output.slice(replacement.end);
  }
  return output;
}

function wrapFenced(content: string, lang: string): string {
  let length = 2;
  for (const [run] of content.matchAll(/`+/g))
    length = Math.max(length, run.length);
  const fence = "`".repeat(length + 1);
  return [fence + lang, content, fence].join("\n");
}

function detectFrontmatterEnd(text: string): number | undefined {
  const match = text.match(
    /^---\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)(?:\r?\n|$)/
  );
  if (!match) return undefined;
  return match[0].length;
}

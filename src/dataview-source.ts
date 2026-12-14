import type { DataviewIndex, DataviewPage } from "./dataview-index.js";

type Predicate = (page: DataviewPage) => boolean;

export function parseDataviewSource(
  source: string,
  index: DataviewIndex,
  origin?: string
): Predicate {
  const lexer =
    /\s*(\[\[[^\]\r\n]*\]\]|"(?:[^"\\\r\n]|\\.)*"|#[\p{L}\p{N}_/-]+|[()!-]|(?:and|or|outgoing)\b)/iuy;
  let offset = 0;
  let token = next();

  function next() {
    if (source.slice(offset).trim() === "") return "";
    lexer.lastIndex = offset;
    const match = lexer.exec(source);
    if (!match) throw invalidSource();
    offset = lexer.lastIndex;
    return match[1];
  }

  function invalidSource() {
    return new SyntaxError(`Invalid Dataview source: ${source}`);
  }

  function accept(expected: string) {
    if (token.toLowerCase() !== expected) return false;
    token = next();
    return true;
  }

  function expect(expected: string) {
    if (!accept(expected)) throw invalidSource();
  }

  function links(outgoing: boolean): Predicate {
    if (!token.startsWith("[[")) throw invalidSource();
    const target = index.page(token, origin);
    token = next();
    if (outgoing) expect(")");
    if (!target) return () => false;
    const paths = new Set(
      (outgoing ? target.file.outlinks : target.file.inlinks).map(
        (link) => link.path
      )
    );
    return (page) => paths.has(page.file.path);
  }

  function primary(): Predicate {
    if (accept("!") || accept("-")) {
      const operand = primary();
      return (page) => !operand(page);
    }
    if (accept("(")) {
      const result = or();
      expect(")");
      return result;
    }
    if (accept("outgoing")) {
      expect("(");
      return links(true);
    }
    if (token.startsWith("[[")) return links(false);
    if (token.startsWith("#")) {
      const tag = token.toLowerCase();
      token = next();
      return (page) => page.file.tags.includes(tag);
    }
    if (token.startsWith('"')) {
      const path: string = JSON.parse(token);
      token = next();
      if (path === "" || path === "/") return () => true;
      if (index.folders.has(path)) {
        return (page) =>
          page.file.folder === path || page.file.folder.startsWith(path + "/");
      }
      const file =
        index.pagesByPath.get(path) ?? index.pagesByPath.get(path + ".md");
      return (page) => page === file;
    }
    throw invalidSource();
  }

  function and(): Predicate {
    let left = primary();
    while (accept("and")) {
      const previous = left;
      const right = primary();
      left = (page) => previous(page) && right(page);
    }
    return left;
  }

  function or(): Predicate {
    let left = and();
    while (accept("or")) {
      const previous = left;
      const right = and();
      left = (page) => previous(page) || right(page);
    }
    return left;
  }

  if (!token) return () => true;
  const result = or();
  if (token) throw invalidSource();
  return result;
}

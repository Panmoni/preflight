// XML well-formedness check for the sanctions-list snapshots. The parsers read
// fields with regular expressions, so this runs first: every tag must close in
// order under one root, or the file is refused. A truncated download then
// fails loudly instead of silently shrinking the list.

export class XmlError extends Error {}

const NAME = /^[A-Za-z_:][\w.:-]*$/;

/** Throws XmlError unless the document is well-formed: one root, every tag closed in order. */
export function assertWellFormedXml(xml: string): void {
  const stack: string[] = [];
  let rootClosed = false;
  let sawRoot = false;
  let i = 0;
  const fail = (what: string, at: number): never => {
    throw new XmlError(`${what} at offset ${at}`);
  };
  const skipTo = (end: string, from: number, what: string): number => {
    const j = xml.indexOf(end, from);
    if (j < 0) fail(`unterminated ${what}`, from);
    return j + end.length;
  };

  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    const text = xml.slice(i, lt < 0 ? xml.length : lt);
    if (stack.length === 0 && text.trim() !== "") fail("text outside the root element", i);
    if (lt < 0) break;

    if (xml.startsWith("<?", lt)) i = skipTo("?>", lt + 2, "processing instruction");
    else if (xml.startsWith("<!--", lt)) i = skipTo("-->", lt + 4, "comment");
    else if (xml.startsWith("<![CDATA[", lt)) {
      if (stack.length === 0) fail("CDATA outside the root element", lt);
      i = skipTo("]]>", lt + 9, "CDATA section");
    } else if (xml.startsWith("<!", lt)) {
      if (sawRoot) fail("declaration after the root element", lt);
      i = skipTo(">", lt + 2, "declaration");
    } else {
      // A tag. Quoted attribute values may hold ">", so scan for the first ">" outside quotes.
      let j = lt + 1;
      let quote = "";
      while (j < xml.length) {
        const c = xml[j];
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === ">") break;
        else if (c === "<") fail("'<' inside a tag", j);
        j++;
      }
      if (j >= xml.length) fail("unterminated tag", lt);
      const body = xml.slice(lt + 1, j);
      i = j + 1;
      if (body.startsWith("/")) {
        const name = body.slice(1).trim();
        const open = stack.pop();
        if (open !== name) fail(`closing </${name}> does not match <${open ?? "nothing"}>`, lt);
        if (stack.length === 0) rootClosed = true;
        continue;
      }
      const selfClosing = body.endsWith("/");
      const name = body.slice(0, selfClosing ? -1 : undefined).trim().split(/\s/, 1)[0] ?? "";
      if (!NAME.test(name)) fail(`bad tag name "${name}"`, lt);
      if (rootClosed) fail("a second root element", lt);
      sawRoot = true;
      if (selfClosing) {
        if (stack.length === 0) rootClosed = true;
      } else stack.push(name);
    }
  }
  if (stack.length > 0) fail(`document ends inside <${stack[stack.length - 1]}>`, xml.length);
  if (!sawRoot) fail("no root element", 0);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Decodes the five predefined entities and numeric character references. */
export function decodeXmlText(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) =>
    e.startsWith("#x") ? String.fromCodePoint(parseInt(e.slice(2), 16)) : e.startsWith("#") ? String.fromCodePoint(Number(e.slice(1))) : ENTITIES[e]!,
  );
}

/** Text of the first <tag>…</tag> in s, decoded and trimmed; null when absent. */
export function firstText(s: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(s);
  return m ? decodeXmlText(m[1]!).trim() : null;
}

/** Every <tag>…</tag> body in s, in document order. */
export function allBlocks(s: string, tag: string): string[] {
  return [...s.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]!);
}

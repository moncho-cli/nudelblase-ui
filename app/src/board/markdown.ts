/**
 * A small markdown subset, parsed into data the renderer turns into React elements.
 *
 * ## Why not a markdown library
 *
 * The text this parses comes from an **asset**, which means it can come from another
 * peer — an agent, a URL, a file someone dropped. Rendering that is the one place in
 * this board where untrusted content becomes markup, so the renderer must never build
 * HTML strings. This parser produces a *tree*, and `app/src/board/TextWidget.tsx` walks
 * it into React elements, which escape their text by construction. There is no
 * `dangerouslySetInnerHTML` anywhere in that path, so there is no injection to escape
 * from — the safety is structural rather than a sanitiser someone has to remember.
 *
 * ## What it supports, and what it does not
 *
 * Headings, paragraphs, ordered and unordered lists, fenced code, blockquotes, rules,
 * and inline code / bold / italic / links. Deliberately *not* supported: raw HTML,
 * tables, footnotes, reference links, and nested inline emphasis. That is not laziness
 * — an MVP that renders a document is a demo, and a half-implemented CommonMark is a
 * liability that looks like one. Unsupported syntax degrades to the literal text the
 * author typed, which is honest.
 *
 * ## Why it lives in its own file
 *
 * It is pure: a string in, a tree out, no React and no DOM. So the tests can assert on
 * the *parse* — which is where the edge cases are — without rendering anything.
 */

/** A run of text with an inline style. The renderer maps each to an element. */
export type Inline =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; value: string }
  | { type: 'em'; value: string }
  | { type: 'link'; href: string; value: string };

/** A block-level element. */
export type Block =
  | { type: 'heading'; level: 1 | 2 | 3; inline: Inline[] }
  | { type: 'paragraph'; inline: Inline[] }
  | { type: 'list'; ordered: boolean; items: Inline[][] }
  | { type: 'code'; text: string }
  | { type: 'quote'; inline: Inline[] }
  | { type: 'rule' };

/**
 * The schemes a link may use.
 *
 * An allow-list rather than a deny-list, because the deny-list is where link
 * sanitising always goes wrong: `javascript:` has too many spellings (`java\nscript:`,
 * `JaVaScRiPt:`, leading control characters) to enumerate, while the set of schemes a
 * markdown document legitimately needs is short and closed. Anything else — including
 * `javascript:`, `data:` and `vbscript:` — loses its link and keeps its text.
 */
const SAFE_SCHEME = /^(https?:|mailto:|#|\/|\.\/|\.\.\/)/i;

/**
 * A link's href, or `null` when the scheme is not one we will follow.
 *
 * **Control characters and whitespace are stripped first**, and that is the
 * security-relevant part. Browsers remove tabs, newlines and other C0 controls from a URL
 * before resolving it, so `java\tscript:alert(1)` in an `href` is *followed as*
 * `javascript:alert(1)`. A checker that tested the raw string would see no scheme at all
 * — the tab breaks the pattern — and wave it through as a relative path. Stripping first
 * means what gets judged is what the browser will actually navigate to.
 *
 * This is the classic bypass for exactly this class of filter, which is why it is handled
 * *before* the pattern rather than inside it: a regex broad enough to tolerate the noise
 * would be broad enough to tolerate it in the scheme name too.
 */
export function safeHref(href: string): string | null {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(href ?? '')
    .replace(/[\u0000-\u001f\u007f\s]/g, '')
    .trim();
  if (!cleaned) return null;
  // Now that the noise is gone, anything scheme-shaped must be on the list. A string with
  // no scheme is a relative path, which markdown links use and which cannot introduce a
  // scheme the document did not have.
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned)) {
    return SAFE_SCHEME.test(cleaned) ? cleaned : null;
  }
  return cleaned;
}

/**
 * Split a line of text into styled runs.
 *
 * Scans for the earliest inline token rather than splitting on each pattern in turn, so
 * `` `a **b** c` `` keeps its `**b**` as literal text: inside a code span, the backticks
 * win because they start first. Alternation order in the pattern is what decides ties at
 * the same index — `` ` `` before `**` before `*` — which is why bold is matched before
 * italic and never the other way round.
 */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;

  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push({ type: 'text', value: text.slice(last, match.index) });
    const token = match[0];

    if (token.startsWith('`')) {
      out.push({ type: 'code', value: token.slice(1, -1) });
    } else if (token.startsWith('**')) {
      out.push({ type: 'strong', value: token.slice(2, -2) });
    } else if (token.startsWith('[')) {
      const parts = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      const href = parts ? safeHref(parts[2]) : null;
      // An unusable target keeps the author's text and drops only the link, so nothing
      // they wrote disappears — it just stops being clickable.
      out.push(
        href && parts
          ? { type: 'link', href, value: parts[1] }
          : { type: 'text', value: parts ? parts[1] : token },
      );
    } else {
      out.push({ type: 'em', value: token.slice(1, -1) });
    }

    last = match.index + token.length;
  }

  if (last < text.length) out.push({ type: 'text', value: text.slice(last) });
  return out;
}

/** The heading level a line asks for, or `null` when it is not a heading. */
function headingLevel(line: string): 1 | 2 | 3 | null {
  const match = /^(#{1,6})\s+(.*)$/.exec(line);
  if (!match) return null;
  // Levels below 3 collapse into 3: a widget is a small box in a circle, and an `h6` in
  // it is a subheading pretending to be body text.
  return Math.min(match[1].length, 3) as 1 | 2 | 3;
}

/**
 * Parse a markdown document into blocks.
 *
 * Line-oriented, one pass, no lookahead beyond the current block. That is enough for the
 * subset above and keeps the whole thing readable in one sitting, which a general parser
 * is not.
 */
export function parseMarkdown(source: string): Block[] {
  const lines = String(source ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const blocks: Block[] = [];

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];

    if (line.trim() === '') {
      index++;
      continue;
    }

    // Fenced code, first: its body is not parsed at all, so it has to be recognised
    // before anything that would try.
    if (/^\s*```/.test(line)) {
      const body: string[] = [];
      index++;
      while (index < lines.length && !/^\s*```/.test(lines[index])) {
        body.push(lines[index]);
        index++;
      }
      index++; // the closing fence, if there is one — an unterminated block ends the file
      blocks.push({ type: 'code', text: body.join('\n') });
      continue;
    }

    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      blocks.push({ type: 'rule' });
      index++;
      continue;
    }

    const level = headingLevel(line);
    if (level !== null) {
      blocks.push({ type: 'heading', level, inline: parseInline(line.replace(/^#+\s+/, '')) });
      index++;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ''));
        index++;
      }
      blocks.push({ type: 'quote', inline: parseInline(quote.join(' ')) });
      continue;
    }

    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      const ordered = Boolean(item[2]);
      const items: Inline[][] = [];
      while (index < lines.length) {
        const next = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(lines[index]);
        // A different marker ends the run: switching from `-` to `1.` starts a new list
        // rather than continuing this one, which is what every markdown renderer does.
        if (!next || Boolean(next[2]) !== ordered) break;
        items.push(parseInline(next[3]));
        index++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // A paragraph runs to the next blank line or the start of any other block.
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index];
      if (
        current.trim() === '' ||
        /^\s*```/.test(current) ||
        /^\s*>/.test(current) ||
        headingLevel(current) !== null ||
        /^\s*(?:([-*+])|(\d+)[.)])\s+/.test(current)
      ) {
        break;
      }
      paragraph.push(current);
      index++;
    }
    blocks.push({ type: 'paragraph', inline: parseInline(paragraph.join(' ').trim()) });
  }

  return blocks;
}

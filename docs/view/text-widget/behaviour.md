# Text widget

A `text` asset shows its **contents**, not an icon.

## Why it is not just another kind of tile

Every other kind is an icon and a name, and that is right for a picture: looking at the
thing is how you know what it is. A document is the opposite — its name is the one part
that is *not* its content — so a note, a markdown file or a JSON blob is fetched and
rendered in place.

Which kind an asset gets is decided by its **media type first**, and only by its URI when
there is none (`nudelblase/model.ts#inferAssetKind`). That ordering is what makes this work
at all: the board stores a dropped file behind an opaque `/api/content/<id>` URI with no
extension, so a `.md` file is only recognisable as markdown because the producer said
`text/markdown` and the inference believed it over the filename.

## Nothing here builds HTML

The document can come from **another peer** — an agent, a URL, a file someone dropped — so
this is the one place in the board where untrusted content becomes markup. The defence is
structural rather than a sanitiser:

- `app/src/board/markdown.ts#parseMarkdown` returns a **tree**, never a string;
- `app/src/board/TextWidget.tsx#TextWidget` walks that tree into React elements, which
  escape their own text;
- so there is no `dangerouslySetInnerHTML` anywhere on the path, and nothing to escape
  *from*.

The one place a document can make the browser *do* something is a link, and
`app/src/board/markdown.ts#safeHref` is an **allow-list** of schemes (`http`, `https`,
`mailto`, and relative). An allow-list rather than a deny-list, because the deny-list is
where link filtering always fails: there are too many spellings of `javascript:` to
enumerate, and browsers strip tabs and newlines from a URL before following it, so
`java\tscript:` is live while looking like no scheme at all. `safeHref` therefore removes
those characters **before** judging the scheme, so what it tests is what the browser will
actually navigate to. A refused target loses its link and keeps its text.

Rendered links also carry `target="_blank"` with `rel="noreferrer noopener"`, so a document
from a peer cannot reach back through `window.opener`.

## It is fetched only when it is worth fetching

`TextWidget` takes an `active` flag and does not fetch until it is true. A ring is drawn at
every zoom level, and a Bubble's assets mount whenever the Bubble is on screen, so fetching
on mount would mean one document per asset per Bubble — for widgets drawn too small to read
any of them.

`active` is `scale >= 2`: a 1x tile is an icon whatever it holds. That is the same
condition as "big enough for the bytes to be worth the round trip", so the widget shows the
same glyph every other kind does until a size step makes it readable.

A response is **truncated**, not refused, past `MAX_CHARS`, with a marker saying so — a
document too long to show entirely is still worth showing the start of. A fetch that fails
says `unreachable` rather than rendering nothing, because an empty box and an unreachable
one look identical and only one of them is a bug worth seeing.

## What the subset deliberately leaves out

Headings, paragraphs, lists, fenced code, blockquotes, rules, and inline code / bold /
italic / links. **Not** supported: raw HTML, tables, footnotes, reference links, nested
inline emphasis. Unsupported syntax degrades to the literal text the author typed.

That is a decision rather than an omission. A half-implemented CommonMark is a liability
that looks like one, and this is an MVP that needs to render a document, not pass a
conformance suite. Raw HTML is excluded for the same reason `safeHref` exists: a markdown
feature that renders author-supplied markup would undo the structural safety above.

## Proven by

`tests/markdown.test.mjs` — the parser as a unit, including the scheme allow-list against
the spellings an attacker would try, and `tests/board-model.test.mjs` for the wiring: that
a `text` asset renders the widget, and only at a readable size.

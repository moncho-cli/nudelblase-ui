/**
 * The markdown subset, and the one place in this board where content from a peer becomes
 * markup.
 *
 * The parse is tested rather than the render because the parse is where the decisions
 * are: which block a line starts, where inline emphasis ends, and — the reason this file
 * exists at all — whether a link target is one we are willing to follow. Rendering is a
 * tree walk with nothing to decide.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseInline, parseMarkdown, safeHref } from '../app/src/board/markdown.ts';

/** The plain text of a run of inline nodes, for assertions about emphasis only. */
const textOf = (nodes) => nodes.map((node) => node.value).join('');

describe('markdown: the link scheme allow-list', () => {
  it('allows the schemes a document actually needs', () => {
    for (const href of [
      'https://example.com/x',
      'http://example.com',
      'mailto:someone@example.com',
      '#a-heading',
      '/api/content/ast_1',
      './sibling.md',
      '../up.md',
    ]) {
      assert.equal(safeHref(href), href, `${href} should be followable`);
    }
  });

  it('refuses javascript:, in every spelling an attacker would try', () => {
    // A deny-list is where link sanitising goes wrong, because the spellings are not
    // finite. This asserts the allow-list catches the well-known evasions rather than
    // the pattern being read as sufficient.
    for (const href of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'JAVASCRIPT:alert(1)',
      '  javascript:alert(1)',
      'java\tscript:alert(1)',
      'jav\tascript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'blob:https://example.com/uuid',
    ]) {
      assert.equal(safeHref(href), null, `${JSON.stringify(href)} must not be followed`);
    }
  });

  it('drops the link but keeps the author’s text', () => {
    // The point of refusing an href is to refuse the *navigation*, never to make the
    // sentence disappear — a reader should see what was written. The trailing `)` is
    // incidental: the href pattern stops at the first `)`, so the author's own closing
    // bracket is left as ordinary text. What must not survive is the *link*.
    const nodes = parseInline('see [click me](javascript:alert(1)) now');
    const text = textOf(nodes);

    assert.equal(
      nodes.some((node) => node.type === 'link'),
      false,
      'no link node survives',
    );
    assert.ok(text.includes('see click me'), 'the author’s words are kept');
    assert.ok(text.endsWith('now'), 'and so is the text after the link');
    assert.ok(!text.includes('javascript'), 'the refused target is gone entirely');
  });

  it('keeps a link whose target is fine, unusual though it is', () => {
    const nodes = parseInline('[ok](https://example.com/a(b))');
    // The pattern stops at the first `)`, so the target is truncated rather than the
    // whole run being lost. Documenting the limitation rather than pretending otherwise.
    assert.equal(nodes[0].type, 'link');
    assert.equal(nodes[0].href, 'https://example.com/a(b');
  });
});

describe('markdown: inline', () => {
  it('reads code, bold and italic', () => {
    assert.deepEqual(parseInline('a `b` c'), [
      { type: 'text', value: 'a ' },
      { type: 'code', value: 'b' },
      { type: 'text', value: ' c' },
    ]);
    assert.deepEqual(parseInline('**bold**'), [{ type: 'strong', value: 'bold' }]);
    assert.deepEqual(parseInline('*it*'), [{ type: 'em', value: 'it' }]);
  });

  it('lets a code span win over the emphasis inside it', () => {
    // The backtick starts first, so `` `a **b** c` `` is one code span. Getting this
    // wrong is how a document about markdown renders its own examples.
    const nodes = parseInline('`a **b** c`');
    assert.deepEqual(nodes, [{ type: 'code', value: 'a **b** c' }]);
  });

  it('treats an unclosed marker as literal text', () => {
    // Degrading to what the author typed is the honest failure: a half-open `**` must not
    // swallow the rest of the line.
    assert.deepEqual(parseInline('a ** b'), [{ type: 'text', value: 'a ** b' }]);
    assert.deepEqual(parseInline('a ` b'), [{ type: 'text', value: 'a ` b' }]);
  });
});

describe('markdown: blocks', () => {
  it('reads headings, clamping deep levels to three', () => {
    const blocks = parseMarkdown('# one\n\n###### six');
    assert.deepEqual(blocks[0], { type: 'heading', level: 1, inline: [{ type: 'text', value: 'one' }] });
    // A widget is a small box in a circle; an h6 in it is body text pretending to be a
    // heading, so the level stops at 3.
    assert.equal(blocks[1].level, 3);
  });

  it('keeps a fenced block verbatim, markdown and all', () => {
    const blocks = parseMarkdown('```\n# not a heading\n**not bold**\n```');
    assert.deepEqual(blocks, [{ type: 'code', text: '# not a heading\n**not bold**' }]);
  });

  it('ends a code block at the closing fence and resumes parsing', () => {
    const blocks = parseMarkdown('```\ncode\n```\n\n# after');
    assert.equal(blocks[0].type, 'code');
    assert.equal(blocks[1].type, 'heading');
  });

  it('closes an unterminated fence at the end of the file', () => {
    // A document that was truncated mid-block must still render, not vanish.
    const blocks = parseMarkdown('```\nstill going');
    assert.deepEqual(blocks, [{ type: 'code', text: 'still going' }]);
  });

  it('reads lists, and starts a new one when the marker changes', () => {
    const bullets = parseMarkdown('- a\n- b');
    assert.equal(bullets[0].type, 'list');
    assert.equal(bullets[0].ordered, false);
    assert.equal(bullets[0].items.length, 2);

    // Switching from `-` to `1.` is a new list, which is what every renderer does.
    const both = parseMarkdown('- a\n1. b');
    assert.equal(both.length, 2);
    assert.equal(both[0].ordered, false);
    assert.equal(both[1].ordered, true);
  });

  it('joins a wrapped paragraph onto one line', () => {
    // A hard wrap in the source is not a line break in the output, which is the whole
    // reason markdown is readable as plain text.
    const blocks = parseMarkdown('one line\nand the next');
    assert.equal(blocks.length, 1);
    assert.equal(textOf(blocks[0].inline), 'one line and the next');
  });

  it('reads a quote and a rule', () => {
    assert.deepEqual(parseMarkdown('> quoted'), [
      { type: 'quote', inline: [{ type: 'text', value: 'quoted' }] },
    ]);
    assert.deepEqual(parseMarkdown('---'), [{ type: 'rule' }]);
  });

  it('splits blocks on the blank line and ignores the extra ones', () => {
    assert.equal(parseMarkdown('a\n\n\n\nb').length, 2);
    assert.deepEqual(parseMarkdown('   \n\n  '), []);
  });

  it('handles CRLF, which a file from anywhere may carry', () => {
    const blocks = parseMarkdown('# a\r\n\r\nbody\r\n');
    assert.equal(blocks[0].type, 'heading');
    assert.equal(textOf(blocks[0].inline), 'a');
    assert.equal(textOf(blocks[1].inline), 'body');
  });

  it('returns nothing for empty or missing input rather than throwing', () => {
    // The widget renders whatever it fetched, and a fetch may yield an empty body.
    for (const input of ['', undefined, null, '\n\n']) {
      assert.deepEqual(parseMarkdown(input), []);
    }
  });

  it('does not treat a heading marker as a heading inside a sentence', () => {
    const blocks = parseMarkdown('a # b');
    assert.equal(blocks[0].type, 'paragraph');
    assert.equal(textOf(blocks[0].inline), 'a # b');
  });
});

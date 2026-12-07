/**
 * The mock paths: scripted agents a Bubble can be born attached to.
 *
 * The board is a demo of the *protocol*, not of a model. What makes that demo
 * convincing is a Bubble that behaves like a served agent from the first second —
 * it thinks, it answers in your own words, and it hangs something on the ring — with
 * no key, no model and no second process to start. A **mock path** is one such
 * scripted agent: a name, an accent, the lines it says and the asset it produces.
 *
 * ## Why the catalogue lives in the board realm
 *
 * Two peers need this data and they are on opposite sides of the wire. The server
 * (`api/mock-agent.js`) needs it to *serve* a path, and the view needs it to *assign*
 * one when a Bubble is added. Putting it here — where `api/board-store.js` already
 * imports the model from — means there is one copy rather than two that drift, and
 * one place to add an eleventh path.
 *
 * ## What a path is not
 *
 * It is not part of the nudelblase protocol. The protocol carries what was *said*,
 * not how it was produced; a mock path is a producer, and the protocol is exactly as
 * indifferent to it as it is to a real model. Everything the demo feels is therefore
 * expressed in ordinary protocol terms: the Bubble's `label` (its name says which
 * path it is), its `color`, a `config.agentUri` pointed at this path, and the
 * `conversation`/`assets` of the patch the path answers with.
 *
 * ## Why the name is the indicator
 *
 * `title` is written straight onto the Bubble, so glancing at a board of them tells
 * you which script each one runs — "Metrics" wants a trend, "Incident review" wants a
 * write-up. That is the whole reason a path carries a *name* and a *blurb* rather
 * than an opaque id: on a demo board the label is the only affordance there is.
 */

import type { CreateBubbleInput } from './factory.ts';

/**
 * The shape a path's asset is drawn from.
 *
 * A figure is *data*, and the server turns it into bytes (`api/mock-agent.js`). Keeping
 * it as numbers here rather than as SVG means a path describes *what it shows* instead
 * of how to draw it, so the drawing can be improved once for all ten.
 */
export interface MockFigure {
  style: 'line' | 'bars' | 'scatter' | 'steps' | 'gauge';
  /** What the asset says it is, drawn into the picture. */
  caption: string;
  /** The series, each value 0…1 of the plot's height. Nudged per message, so it varies. */
  points: number[];
  /** The line or fill colour, usually the path's own accent. */
  accent: string;
}

export interface MockAssetSpec {
  /** The file's name on the asset route: `/api/mock/asset/<path>/<slug>`. */
  slug: string;
  /** The label the ring shows. */
  label: string;
  kind: 'image' | 'text';
  /**
   * How large to draw it. A document is only *read* at 2x
   * (`app/src/board/TextWidget.tsx`), so a text asset states its scale or it renders
   * as a three-letter glyph — see `app/src/board/AssetView.tsx#roomToRead`.
   */
  scale?: 1 | 2 | 4;
  /** Free-form provenance, shown as the tile's tooltip. */
  note: string;
  /** How an `image` is drawn. */
  figure?: MockFigure;
  /** The markdown a `text` asset serves. `{said}` and `{turn}` are substituted. */
  body?: string;
}

export interface MockPath {
  /** The id in the agent URI, and what `mockPathFor` looks up. */
  id: string;
  /** The Bubble's name: the human-visible indicator of what this path produces. */
  title: string;
  /** The Bubble's accent. */
  color: string;
  /** One line on what this path produces, for a tooltip. */
  blurb: string;
  /**
   * The first thing this path says, unprompted, when a Bubble is born attached to it.
   *
   * A new Bubble must not be a blank circle waiting for the user to guess what it wants.
   * The opening says what this path is *for*, in its own voice, and `{said}` is the
   * sample question below — so the invitation doubles as an example of what to type.
   */
  opening: string;
  /**
   * A plausible question this path answers, used only to draw the opening's sample asset.
   *
   * The sample is what makes the cold open land: a figure has to be *about* something, and
   * a document that reported "that" would be a template with a hole in it. It is not a
   * user message — nothing is said into the conversation on its behalf — so the opening
   * asset is turn `0` and can never be confused with a real answer.
   */
  sample: string;
  /**
   * How long this path "thinks" before each beat, in ms.
   *
   * The number *is* the demo. The board shows a Bubble as working while its request is
   * open (`app/src/board/useAgentPolling.ts`), so a path that answered instantly would
   * never be seen to think at all. The spread across paths is what makes two Bubbles
   * feel like different agents rather than one script twice.
   *
   * Every path stays inside **2–3s**, which is the band the demo reads as work rather
   * than as a stall: below it the thinking is over before it registers, and above it a
   * Bubble looks wedged. The opening and the acknowledgement both wait it out in full,
   * and the result beat waits half of it, because work that is nearly done should read
   * as almost finished (`api/mock-agent.js#answerMock`).
   */
  thinkMs: number;
  /** The first line, mid-work. `{said}` becomes the user's own words. */
  ack: string;
  /** The closing line. `{said}` and `{asset}` are substituted. */
  answer: string;
  asset: MockAssetSpec;
}

/** Where the mock's agent route lives. One prefix, so the server mounts it once. */
export const MOCK_AGENT_PREFIX = '/api/mock/agent/';
/** Where a mock's asset bytes live. */
export const MOCK_ASSET_PREFIX = '/api/mock/asset/';

/**
 * The ten paths.
 *
 * Deliberate spread: seven draw a figure and three write a document, because a demo
 * that only ever produced a chart would show one half of what an asset can be. The
 * tints come from the same six the Bubble toolbar offers
 * (`app/src/board/BubbleToolbar.tsx`) so an assigned path is also a colour a user could
 * have chosen themselves.
 */
export const MOCK_PATHS: readonly MockPath[] = [
  {
    id: 'metrics',
    title: 'Metrics',
    color: '#6f8cff',
    blurb: 'draws a throughput chart from whatever you asked about',
    opening: 'Metrics agent here. Try “{said}” — here is what that gives you:',
    sample: 'why did checkout latency double after the deploy?',
    thinkMs: 2100,
    ack: 'opening a metrics session on “{said}”…',
    answer: 'plotted it — {asset} shows the shape of “{said}”.',
    asset: {
      slug: 'throughput.svg',
      label: 'throughput.svg',
      kind: 'image',
      note: 'sampled from the metrics store for your last message',
      figure: { style: 'line', caption: 'throughput / second', points: [0.22, 0.35, 0.3, 0.55, 0.48, 0.72, 0.66, 0.9], accent: '#6f8cff' },
    },
  },
  {
    id: 'revenue',
    title: 'Revenue',
    color: '#f6ad55',
    blurb: 'books the last weeks of revenue into a bar chart',
    opening: 'Revenue agent here. Try “{said}” — here is the shape of it:',
    sample: 'how did revenue land over the last seven weeks?',
    thinkMs: 2400,
    ack: 'pulling the revenue lines for “{said}”…',
    answer: 'booked. {asset} breaks “{said}” down by week.',
    asset: {
      slug: 'revenue-by-week.svg',
      label: 'revenue-by-week.svg',
      kind: 'image',
      note: 'closed weeks, then the one still running',
      figure: { style: 'bars', caption: 'revenue by week', points: [0.4, 0.52, 0.47, 0.68, 0.61, 0.83, 0.75], accent: '#f6ad55' },
    },
  },
  {
    id: 'anomalies',
    title: 'Anomaly scan',
    color: '#f687b3',
    blurb: 'hunts outliers and marks every one it found',
    opening: 'Anomaly scan here. Try “{said}” — here is what I would flag:',
    sample: 'anything odd in the overnight metrics?',
    thinkMs: 2700,
    ack: 'scanning for outliers around “{said}”…',
    answer: 'found a few — {asset} marks every outlier off the trend.',
    asset: {
      slug: 'anomalies.svg',
      label: 'anomalies.svg',
      kind: 'image',
      note: 'points away from the fitted line, flagged',
      figure: { style: 'scatter', caption: 'values vs. trend', points: [0.3, 0.34, 0.29, 0.8, 0.36, 0.33, 0.18, 0.4, 0.31], accent: '#f687b3' },
    },
  },
  {
    id: 'inventory',
    title: 'Inventory',
    color: '#68d391',
    blurb: 'counts stock levels and names the shortfalls',
    opening: 'Inventory agent here. Try “{said}” — here is the count:',
    sample: 'what is about to run out of stock?',
    thinkMs: 2000,
    ack: 'checking stock levels against “{said}”…',
    answer: 'counted. {asset} has the shortfalls highlighted.',
    asset: {
      slug: 'stock-levels.svg',
      label: 'stock-levels.svg',
      kind: 'image',
      note: 'on-hand against the reorder line',
      figure: { style: 'bars', caption: 'on hand / reorder', points: [0.72, 0.44, 0.86, 0.31, 0.6, 0.78, 0.52], accent: '#68d391' },
    },
  },
  {
    id: 'sentiment',
    title: 'Sentiment',
    color: '#9f7aea',
    blurb: 'reads the mood of your message into a gauge',
    opening: 'Sentiment agent here. Try “{said}” — here is the reading:',
    sample: 'how do people feel about the new pricing?',
    thinkMs: 2600,
    ack: 'reading the tone of “{said}”…',
    answer: 'the mood is mostly warm — {asset} is the gauge.',
    asset: {
      slug: 'sentiment.svg',
      label: 'sentiment.svg',
      kind: 'image',
      note: 'a single score, because a mood is one number',
      figure: { style: 'gauge', caption: 'sentiment', points: [0.68], accent: '#9f7aea' },
    },
  },
  {
    id: 'latency',
    title: 'Latency',
    color: '#4fd1c5',
    blurb: 'traces the slow tail of a request, step by step',
    opening: 'Latency agent here. Try “{said}” — here is the tail:',
    sample: 'where does the request time actually go?',
    thinkMs: 2500,
    ack: 'tracing request latency for “{said}”…',
    answer: 'p95 is the story — {asset} shows where the tail is.',
    asset: {
      slug: 'latency-tail.svg',
      label: 'latency-tail.svg',
      kind: 'image',
      note: 'the slow tail, not the average',
      figure: { style: 'steps', caption: 'latency percentiles', points: [0.14, 0.22, 0.3, 0.42, 0.58, 0.74, 0.95], accent: '#4fd1c5' },
    },
  },
  {
    id: 'forecast',
    title: 'Forecast',
    color: '#6f8cff',
    blurb: 'fits a trend and projects it four weeks out',
    opening: 'Forecast agent here. Try “{said}” — here is the projection:',
    sample: 'where does signup go in the next four weeks?',
    thinkMs: 2900,
    ack: 'fitting a trend to “{said}”…',
    answer: 'projected four weeks out — {asset} draws it.',
    asset: {
      slug: 'forecast.svg',
      label: 'forecast.svg',
      kind: 'image',
      note: 'history, then the projected stretch',
      figure: { style: 'line', caption: 'forecast, +4 weeks', points: [0.3, 0.38, 0.36, 0.5, 0.62, 0.58, 0.7, 0.82, 0.88], accent: '#6f8cff' },
    },
  },
  {
    id: 'incident',
    title: 'Incident review',
    color: '#f6ad55',
    blurb: 'writes the timeline of what you described, as a document',
    opening: 'Incident review here. Try “{said}” — here is the write-up:',
    sample: 'checkout started 500ing right after the 14:02 deploy',
    thinkMs: 2800,
    ack: 'reconstructing the timeline of “{said}”…',
    answer: 'wrote it up — {asset} is the review.',
    asset: {
      slug: 'review.md',
      label: 'incident-review.md',
      kind: 'text',
      scale: 2,
      note: 'markdown, so the document is the asset',
      body: [
        '# Incident review',
        '',
        `**What was reported.** ${'{said}'}`,
        '',
        '## Timeline',
        '',
        '1. `14:02` — first alert fires; error rate crosses the page threshold.',
        '2. `14:06` — on-call acknowledges and opens a channel.',
        '3. `14:21` — the bad deploy is identified and rolled back.',
        '4. `14:29` — error rate returns to baseline; incident closed.',
        '',
        '## What to change',
        '',
        '- The alert fired 4 minutes after the deploy, not on it: page on the deploy.',
        '- Rollback took 15 minutes because the runbook assumed a different service.',
      ].join('\n'),
    },
  },
  {
    id: 'brief',
    title: 'Research brief',
    color: '#4fd1c5',
    blurb: 'writes a short brief on the topic you named',
    opening: 'Research brief here. Try “{said}” — here is the brief:',
    sample: 'does the new onboarding actually retain people?',
    thinkMs: 3000,
    ack: 'gathering sources on “{said}”…',
    answer: 'here is the brief — {asset} sums up what I found.',
    asset: {
      slug: 'brief.md',
      label: 'brief.md',
      kind: 'text',
      scale: 2,
      note: 'sources, then the one-line answer',
      body: [
        '# Research brief',
        '',
        `**Question.** ${'{said}'}`,
        '',
        '## What the sources agree on',
        '',
        '- The effect is real and shows up in more than one dataset.',
        '- It is strongest in the first two weeks, then decays.',
        '',
        '## Where they disagree',
        '',
        '- Two of the five attribute it to the rollout; three to seasonality.',
        '',
        '> One line: it is probably both, and the split is what to measure next.',
      ].join('\n'),
    },
  },
  {
    id: 'checklist',
    title: 'Release check',
    color: '#68d391',
    blurb: 'walks the release gates and lists what is still open',
    opening: 'Release check here. Try “{said}” — here are the gates:',
    sample: 'is the billing service ready to ship?',
    thinkMs: 2300,
    ack: 'walking the release gates for “{said}”…',
    answer: 'gates walked — {asset} lists what is still open.',
    asset: {
      slug: 'gates.md',
      label: 'release-check.md',
      kind: 'text',
      scale: 2,
      note: 'what passed, and the one thing that did not',
      body: [
        '# Release check',
        '',
        `**Scope.** ${'{said}'}`,
        '',
        '## Gates',
        '',
        '- [x] Tests green on the branch',
        '- [x] Migration rehearsed on a copy of production',
        '- [x] Rollback path written down and timed',
        '- [ ] Changelog entry — **still open**',
        '',
        '## Call',
        '',
        'Ship once the changelog is in; nothing else is blocking.',
      ].join('\n'),
    },
  },
];

/** One path by id, or `undefined` when nothing answers to it. */
export function mockPathFor(id: string): MockPath | undefined {
  return MOCK_PATHS.find((path) => path.id === id);
}

/**
 * The path named by an agent URI, or `undefined` for a URI that is not the mock's.
 *
 * The view uses this to explain a Bubble it did not create — a saved board, or one
 * loaded from disk — without storing anything more than the URI it already has.
 */
export function mockPathForAgentUri(agentUri: string): MockPath | undefined {
  const id = pathIdFromAgentUri(agentUri);
  return id ? mockPathFor(id) : undefined;
}

/** The path id inside an agent URI, or `null` when it is not one of ours. */
export function pathIdFromAgentUri(agentUri: string): string | null {
  const text = String(agentUri ?? '');
  const at = text.indexOf(MOCK_AGENT_PREFIX);
  if (at === -1) return null;
  const id = text.slice(at + MOCK_AGENT_PREFIX.length).split(/[/?#]/)[0];
  return id || null;
}

/**
 * A random path. `random` is a parameter rather than `Math.random` read inside, so a
 * test can pin the choice and a caller can supply its own source.
 */
export function pickMockPath(random: () => number = Math.random): MockPath {
  // Clamped: a source that hands back exactly 1 (or a negative) must still land in the
  // list rather than past its end.
  const index = Math.min(MOCK_PATHS.length - 1, Math.max(0, Math.floor(random() * MOCK_PATHS.length)));
  return MOCK_PATHS[index];
}

/** Where this path's agent is reachable from `origin`. */
export function mockAgentUri(path: MockPath, origin: string): string {
  return `${String(origin).replace(/\/+$/, '')}${MOCK_AGENT_PREFIX}${path.id}`;
}

/**
 * The URI of this path's asset for one turn.
 *
 * The turn is in the URI on purpose: an asset *is* its URI as far as the merge is
 * concerned (`nudelblase/exchange.ts#mergeAssets`), so a second turn's answer is a
 * second asset while the *same* turn polled twice updates one in place instead of
 * filling the ring with twins.
 *
 * The message rides in it too, and for the same reason. The route that serves these
 * bytes is stateless — it is asked for a URI and nothing else — so the words that make
 * the document say something, and the seed that makes the figure about *this* question,
 * have nowhere else to travel. Carrying them here also keeps the identity honest: two
 * different questions are two different assets, and one question asked twice is one.
 */
export function mockAssetUri(path: MockPath, { turn = 1, said = '' }: { turn?: number; said?: string } = {}): string {
  return `${MOCK_ASSET_PREFIX}${path.id}/${path.asset.slug}?t=${turn}&q=${encodeURIComponent(brief(said, 72))}`;
}

/**
 * The asset a path hangs when it introduces itself, before anything has been asked.
 *
 * Turn `0`, which no user turn can be — `turn` counts user messages, so the first real
 * question is turn `1`. That is what keeps the sample from being mistaken for an answer:
 * it is a different URI from every answer this path will ever give, so the merge treats
 * the two as different assets and neither overwrites the other.
 */
export function mockOpeningAssetUri(path: MockPath): string {
  return mockAssetUri(path, { turn: 0, said: path.sample });
}

/** The opening line, with the path's own sample question in place of `{said}`. */
export function openingTextFor(path: MockPath): string {
  return renderTemplate(path.opening, { said: path.sample });
}

/**
 * A `{said}`/`{asset}`/`{turn}` template filled in.
 *
 * Deliberately a plain replace rather than a template engine: the templates are ours,
 * the placeholders are three, and something that accepted more would accept a typo.
 */
export function renderTemplate(
  template: string,
  vars: { said?: string; asset?: string; turn?: number },
): string {
  return String(template)
    .replace(/\{said\}/g, vars.said ?? 'that')
    .replace(/\{asset\}/g, vars.asset ?? 'the result')
    .replace(/\{turn\}/g, String(vars.turn ?? 1));
}

/**
 * The user's own words, shortened enough to sit inside a sentence.
 *
 * A long paste would otherwise push the agent's line to a wall of quoted text, and the
 * panel is meant to read at a glance (`docs/view/conversation-panel/behaviour.md`).
 */
export function brief(text: string, max = 64): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'that';
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

/**
 * A small deterministic number from a string, for the asset's seed.
 *
 * FNV-1a, and deterministic on purpose: the same message on the same Bubble deserves
 * the same picture, so a repaint or a reload does not redraw the chart under the user.
 */
export function seedFrom(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return Math.abs(hash % 100000);
}

/**
 * A Bubble to add for a path: named, tinted and pointed at the mock's agent.
 *
 * `origin` is passed in rather than read from `window` so this stays a pure function —
 * the view supplies its own origin, and a test supplies a made-up one.
 */
export function mockBubbleInput(
  point: { x: number; y: number },
  { origin, path = pickMockPath() }: { origin: string; path?: MockPath },
): CreateBubbleInput {
  return {
    x: point.x,
    y: point.y,
    title: path.title,
    color: path.color,
    config: {
      agentUri: mockAgentUri(path, origin),
      // Long enough that a deliberate `thinkMs` is actually seen, and short enough that
      // the answer still feels like a reply. See the polling schedule.
      pollMs: 2500,
    },
  };
}

/**
 * Answering the agent's queries — the holder's half of §6.
 *
 * `PROTOCOL.md` §6 is a piggyback: the agent cannot reach the holder, so it asks in a reply and
 * the holder answers on the next poll. This module is the answering: what a `match` searches,
 * what a `fetch` hands back, and when a query is done.
 *
 * The rules are here, pure, and the one thing that needs the network — reading bytes — is a
 * parameter. That is what lets "a `match` finds what the user dropped" be proved without a
 * server, and it keeps the decision about *what* to answer away from the mechanics of fetching.
 *
 * ## Why `deliver: "content"` is the method this board uses first
 *
 * §6.1's three methods are not equal for a board behind a container or a tunnel. `asset` needs
 * the agent to reach the holder's content route; `upload` needs the holder to reach the agent's.
 * `content` needs neither: the bytes ride the poll the holder is already making. So it is the
 * one that works when nothing else can, and it is what this board offers an agent that asks.
 */
import type { Asset, Bubble, LooseAsset, NudelblaseQuery, QueryContent, QueryMatch } from './model.ts';

/**
 * Where an inline answer stops being an answer and starts being a payload.
 *
 * §6.3 requires the holder to bound `content` and to refuse what it cannot deliver within its
 * limit. The number is the same order as the board's own request-body cap, because a `content`
 * travels inside exactly such a body on the next poll — an answer the poll could carry is an
 * answer by definition, and one the poll would be refused for is not.
 */
export const MAX_INLINE_BYTES = 256 * 1024;

/** Bytes a person can read, so a refusal can say how much was too much. */
export function describeBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'kB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Base64, written out rather than borrowed.
 *
 * `btoa` wants a binary string and turns anything above 0xFF into an exception; `Buffer` does
 * not exist in the browser. Neither is portable, and the encoding is sixteen lines — so it is
 * sixteen lines here, one implementation, proved against known vectors in the test.
 */
export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] as number;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    out += BASE64[first >> 2];
    out += BASE64[((first & 0b11) << 4) | ((second ?? 0) >> 4)];
    out += second === undefined ? '=' : BASE64[((second & 0b1111) << 2) | ((third ?? 0) >> 6)];
    out += third === undefined ? '=' : BASE64[third & 0b11_1111];
  }
  return out;
}

/** One thing a `match` may be found in, reduced to what can be searched without fetching. */
export interface MatchSource {
  uri: string;
  label?: string;
  kind?: string;
  bytes?: number;
  note?: string;
}

/**
 * Everything the holder can search, from the whole board.
 *
 * The loose assets are included deliberately: a file the user dropped on the plane and never
 * attached to a Bubble is still a file the user gave the board, and an agent asking "which asset
 * holds the revenue numbers" is asking about the board, not about one Bubble. Excluding them
 * would make the most obvious case — a file sitting on the plane — invisible.
 */
export function matchSources(bubble: Partial<Bubble>, loose: ReadonlyArray<Partial<LooseAsset>> = []): MatchSource[] {
  const from = (asset: Partial<Asset>): MatchSource | null => {
    const uri = String(asset?.uri ?? '');
    if (!uri) return null;
    return {
      uri,
      ...(asset.label ? { label: String(asset.label) } : {}),
      ...(asset.kind ? { kind: String(asset.kind) } : {}),
      ...(Number.isFinite(asset.bytes) ? { bytes: asset.bytes as number } : {}),
      ...(asset.note ? { note: String(asset.note) } : {}),
    };
  };

  return [
    ...(bubble.assets ?? []).map(from),
    ...loose.map(from),
  ].filter((source): source is MatchSource => source !== null);
}

/**
 * What matched, in the order the board holds it.
 *
 * A **plain, case-insensitive substring** over the fields a reader would recognise — the label
 * a person gave it, the `uri` it lives at, and the note a producer attached. §6.2 forbids
 * treating the pattern as a regular expression, and rightly: a pattern that is valid in one
 * implementation and not another is how two peers silently disagree about what matched.
 *
 * Searching the bytes is not done here. It would mean fetching every asset to answer one query,
 * and §6.2 makes `match` a *hint* precisely so it can be cheap — an agent that wants contents
 * follows up with a `fetch` for the one it chose.
 */
export function matchesFor(pattern: string, sources: ReadonlyArray<MatchSource>): QueryMatch[] {
  const needle = pattern.trim().toLowerCase();
  if (!needle) return [];

  return sources
    .filter((source) => {
      const haystack = [source.label, source.uri, source.note]
        .filter((field): field is string => typeof field === 'string')
        .join('\n')
        .toLowerCase();
      return haystack.includes(needle);
    })
    .map((source) => ({
      uri: source.uri,
      ...(source.label ? { label: source.label } : {}),
      ...(source.kind ? { kind: source.kind } : {}),
      ...(Number.isFinite(source.bytes) ? { bytes: source.bytes as number } : {}),
    }));
}

/**
 * Whether this query is waiting for the holder.
 *
 * One state, one meaning: `requested` is the agent saying it has nothing, and every other state
 * is the holder having already said something. That single test is also what makes §6.3's
 * recovery work without a second mechanism — an agent that lost the bytes re-issues the query as
 * `requested`, which is exactly this predicate turning true again.
 */
export function needsAnswer(query: Partial<NudelblaseQuery>): boolean {
  return query?.state === 'requested';
}

/** The `fetch` methods this holder can actually carry out (§6.1). */
export function deliverMethod(query: Partial<NudelblaseQuery>): 'asset' | 'upload' | 'content' {
  if (query.deliver === 'upload' && query.uploadUri) return 'upload';
  // `asset` asks the agent to fetch from this holder's content route, which an agent in a
  // container may not reach — so it is the one method this board does not volunteer. An agent
  // that wants it can say so; the default answer is the method that needs no path at all.
  if (query.deliver === 'asset') return 'asset';
  return 'content';
}

/** What reading an asset's bytes produced, or why it could not be read. */
export interface ReadBytesResult {
  bytes: Uint8Array;
  contentType: string;
}

/** The one impure thing this module needs, so the rules stay provable. */
export interface AnswerDeps {
  /** Read an asset's bytes, or `null` when they cannot be had. */
  readBytes: (uri: string) => Promise<ReadBytesResult | null>;
  /** How large an inline answer may be; overridden only by a test. */
  maxInlineBytes?: number;
}

/**
 * The holder's answer to one query, as a patch onto the query the agent sent.
 *
 * The patch carries the query's `id`, `kind` and original ask, because it merges by `id` and a
 * reader of the merged document should see the question next to its answer. What it adds is the
 * `state`, and either a `content` or the `detail` that says why there is none.
 *
 * A refusal is never silent (§6): a query the holder cannot answer gets `unreachable` or
 * `refused` and a `detail` naming the reason, because a dropped query leaves the agent waiting
 * for something that will never arrive.
 */
export async function answerFor(
  query: NudelblaseQuery,
  sources: ReadonlyArray<MatchSource>,
  { readBytes, maxInlineBytes = MAX_INLINE_BYTES }: AnswerDeps,
): Promise<NudelblaseQuery> {
  const asked: NudelblaseQuery = {
    id: query.id,
    kind: query.kind,
    state: query.state,
    ...(query.why ? { why: query.why } : {}),
    ...(query.uri ? { uri: query.uri } : {}),
    ...(query.pattern ? { pattern: query.pattern } : {}),
    ...(query.deliver ? { deliver: query.deliver } : {}),
    ...(query.uploadUri ? { uploadUri: query.uploadUri } : {}),
  };

  if (query.kind === 'match') {
    const pattern = String(query.pattern ?? '');
    if (!pattern.trim()) {
      return { ...asked, state: 'refused', detail: 'a `match` needs a `pattern` to search for' };
    }
    // An empty list is the honest answer for "nothing matched", and §6.2 insists on it being
    // told apart from "I did not look" — which is why this is `fulfilled` with `matches` and
    // never a `content` that happens to be missing.
    return { ...asked, state: 'fulfilled', content: { matches: matchesFor(pattern, sources) } };
  }

  if (query.kind === 'branch') {
    // Branching is the board's to create, and the board does not create one from a query yet.
    // Saying so is the requirement: §6 forbids the silent drop.
    return { ...asked, state: 'refused', detail: 'this holder does not create branches from a query' };
  }

  // `fetch`. A `sha256:` uri names bytes the holder already holds (§6.1); anything else is a
  // location to retrieve. Both end in the same place — bytes read, or a reason there are none.
  const uri = String(query.uri ?? '');
  if (!uri) return { ...asked, state: 'refused', detail: 'a `fetch` needs a `uri`' };

  const method = deliverMethod(query);
  if (method === 'upload' || method === 'asset') {
    // Neither is built yet, and both are the agent's to ask for by name. Refusing with the
    // method it asked for is more useful than silently answering a different way.
    return {
      ...asked,
      state: 'refused',
      detail: `deliver "${method}" is not offered by this holder yet; ask for "content"`,
    };
  }

  let read: ReadBytesResult | null;
  try {
    read = await readBytes(uri);
  } catch {
    read = null;
  }
  if (!read) {
    return { ...asked, state: 'unreachable', detail: `the bytes at ${uri} could not be read` };
  }

  if (read.bytes.length > maxInlineBytes) {
    return {
      ...asked,
      state: 'refused',
      detail: `the bytes are ${describeBytes(read.bytes.length)}, past this holder's ${describeBytes(maxInlineBytes)} inline limit`,
    };
  }

  // `bytes` is the decoded length so the agent can check what it received (§6.3), and it is the
  // one member that makes a truncated answer detectable rather than merely shorter.
  const content: QueryContent = {
    contentType: read.contentType || 'application/octet-stream',
    base64: toBase64(read.bytes),
    bytes: read.bytes.length,
  };
  return { ...asked, state: 'fulfilled', content };
}

/**
 * Answer every query waiting on the holder.
 *
 * Sequential rather than concurrent: a board with a dozen waiting `fetch`es would otherwise open
 * a dozen requests at once for one poll, which is the shape of thing that gets a peer rate
 * limited. The queries are answered one at a time and all of them are returned, because a query
 * the holder skipped would be a query it silently dropped.
 */
export async function answerQueries(
  bubble: Partial<Bubble>,
  loose: ReadonlyArray<Partial<LooseAsset>>,
  deps: AnswerDeps,
): Promise<NudelblaseQuery[]> {
  const waiting = (bubble.query ?? []).filter(needsAnswer);
  if (waiting.length === 0) return [];

  const sources = matchSources(bubble, loose);
  const answers: NudelblaseQuery[] = [];
  for (const query of waiting) {
    answers.push(await answerFor(query, sources, deps));
  }
  return answers;
}

/**
 * Drop the `content` an answer has already been sent with (§6.3).
 *
 * This runs as a poll goes out, and it is what makes `content` **delivered once**: the answer is
 * written with its bytes, the poll that goes out carries the document as it stands, and the
 * bytes are cleared for every render after it. Re-sending an answer on every poll would turn an
 * inline answer back into exactly the payload problem §5.3 exists to solve.
 *
 * A `requested` query keeps its content: that state is the agent asking again, and clearing it
 * there would empty the answer §6.3's recovery just produced.
 */
export function withoutSentContent(queries: NudelblaseQuery[]): NudelblaseQuery[] {
  let changed = false;
  const next = queries.map((query) => {
    if (query.state === 'requested' || query.content === undefined) return query;
    changed = true;
    const { content: _sent, ...rest } = query;
    return rest as NudelblaseQuery;
  });
  return changed ? next : queries;
}

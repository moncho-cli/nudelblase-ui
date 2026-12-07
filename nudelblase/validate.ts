/**
 * The protocol's validation and conformance suite (JS).
 *
 * Shipping a definition without a way to check it would make "any agent can
 * implement this" an aspiration rather than a fact. This module is the check: it
 * is dependency-free, imports only the protocol realm, and runs in plain Node —
 * so an agent author can validate what they receive and what they return without
 * adopting a board, a framework or a build step.
 *
 * ## Why it reports issues rather than a boolean
 *
 * A bare `false` tells an implementer nothing, and the cost of that lands on the
 * hardest case: a remote agent returning a subtly wrong reply. Every failure here
 * carries a `path` (where in the document) and a `message` (what is wrong), so a
 * caller can print something a human can act on, and a test can assert on the
 * specific defect rather than on "it failed".
 *
 * ## Two things can be validated
 *
 *   - a **nudelblase** — the whole object, as the holder sends it;
 *   - a **reply** — the patch an agent returns, which is a far weaker shape: every
 *     field is optional, and a reply that changes nothing is perfectly valid.
 *
 * Validating the two against the same rules would be wrong. A nudelblase with no
 * `config.agentUri` is fine — it simply has no agent — whereas a reply that tries
 * to set `x`/`y` is not, because position belongs to the holder. So the rules are
 * separated by intent, not shared by accident.
 */
import {
  ASSET_SCALES,
  PROTOCOL_CONFIG_KEYS,
  VIEW_CONFIG_KEYS,
  inferAssetKind,
  type Asset,
  type ConversationMessage,
  type Nudelblase,
  type NudelblaseConfig,
  type ProtocolVersion,
  type ViewConfig,
} from './model.ts';
import { REPLY_RESERVED_CONFIG_KEYS, type ReplyPatch } from './exchange.ts';
import { describeIncompatibility, isCompatible, parseVersion, PROTOCOL_VERSION_STRING } from './protocol.ts';
import { digestOfUri, isDigestUri, isSha256Hex } from './digest.ts';

/** One concrete defect, located and explained. */
export interface ValidationIssue {
  /** Where the problem is, e.g. `assets[2].uri` or `config.pollMs`. */
  path: string;
  message: string;
  /** A refusal means the document cannot be used; a warning means it is usable but suspect. */
  severity: 'error' | 'warning';
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
}

// `capability` is §5.4's member, and it is named here for the *view* reason rather than to
// close the list: §5 keeps the vocabulary open, so this set is what the checker has words
// for, not what the protocol permits.
const ASSET_KINDS = new Set(['image', 'video', 'audio', 'iframe', 'text', 'file', 'capability', 'unknown']);
const ASSET_SOURCES = new Set(['holder', 'agent']);
const MESSAGE_ROLES = new Set(['user', 'agent', 'system']);
const AGENT_PHASES = new Set(['idle', 'working', 'error', 'unknown']);
const QUERY_KINDS = new Set(['fetch', 'match', 'branch']);
const QUERY_STATES = new Set(['requested', 'fulfilled', 'refused', 'unreachable']);
const QUERY_DELIVERS = new Set(['asset', 'upload', 'content']);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** A finite number. `NaN` and `Infinity` survive `typeof x === 'number'`, so check both. */
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** An ISO-8601 timestamp that actually parses, rather than any old string. */
const isTimestamp = (value: unknown): boolean =>
  typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value));

/**
 * Whether a URI is usable as given.
 *
 * Absolute URIs (`https:`, `http:`, `data:`, `blob:`) are taken at face value. A
 * relative URI is legal too — the protocol resolves it against the serving peer —
 * so anything that is a non-empty string without whitespace is accepted, and only
 * an obviously unusable value is refused.
 */
function checkUri(uri: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isNonEmptyString(uri)) {
    issues.push({ path, message: 'an asset needs a non-empty `uri`', severity: 'error' });
    return;
  }
  if (/\s/.test(uri)) {
    issues.push({ path, message: 'a URI must not contain whitespace', severity: 'error' });
  }
  if (uri.startsWith('blob:')) {
    // Legal in a live browser, but it cannot leave the tab that made it, so a peer
    // receiving it will always fail to fetch. Worth flagging loudly rather than
    // letting an agent hand out an address nobody else can reach.
    issues.push({
      path,
      message: 'a `blob:` URI is scoped to the tab that created it and cannot be fetched by a peer',
      severity: 'warning',
    });
  }

  // §5: "`localhost` is a trap and SHOULD NOT be used" — it resolves to the *reader's* host,
  // which is rarely the serving peer's. An agent in a container is the case this exists for: it
  // publishes `localhost:32456`, the board resolves it against its own machine, and the asset is
  // unreachable for a reason the URI does not reveal. A warning rather than an error, because a
  // loopback URI is legal and simply wrong for a peer that is not on the same host.
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(uri)) {
    issues.push({
      path,
      message: 'a `localhost` URI resolves to the reader\'s host, not the serving peer\'s',
      severity: 'warning',
    });
  }

  // §5.3's rationale, made checkable: inline bytes are the one route that travels in the
  // document, and the document is POSTed in full on every poll. A large one is not wrong — it
  // is legal and the merge stays idempotent — but it is re-sent every interval, which is the
  // cost masking exists to remove. A warning, so a peer that has no byte route is not refused.
  if (/^data:/i.test(uri) && uri.length > LARGE_INLINE_URI_CHARS) {
    issues.push({
      path,
      message: `an inline \`data:\` URI of ${uri.length} characters travels in the document on every poll (§5.3)`,
      severity: 'warning',
    });
  }
}

/**
 * Where an inline `data:` URI stops being a convenience and starts being a payload.
 *
 * Not a limit the protocol sets — §5 fixes no size — but the point past which a reader should
 * be told, since §5.3 exists precisely because such bytes are re-sent on every poll.
 */
const LARGE_INLINE_URI_CHARS = 4096;
/**
 * Validate one asset.
 *
 * `id` is required only of a whole nudelblase. In a reply it is optional: an agent
 * adding something new has no id to give, and the holder assigns one when the asset
 * is merged. Demanding it there would refuse the protocol's own reference reply.
 *
 * `indexPath` locates the asset for the message.
 */
export function validateAsset(
  asset: unknown,
  indexPath: string,
  { requireId = true }: { requireId?: boolean } = {},
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const path = indexPath;

  if (!isPlainObject(asset)) {
    return [{ path, message: 'an asset must be an object', severity: 'error' }];
  }

  if (requireId && !isNonEmptyString(asset.id)) {
    issues.push({ path: `${path}.id`, message: 'an asset needs a non-empty `id`', severity: 'error' });
  } else if (!requireId && asset.id !== undefined && !isNonEmptyString(asset.id)) {
    issues.push({ path: `${path}.id`, message: '`id`, when given, must not be empty', severity: 'error' });
  }

  checkUri(asset.uri, `${path}.uri`, issues);

  // §5.3: a `sha256:` URI is the asset's address *and* its integrity claim, so a `sha256`
  // member that disagrees with it names bytes other than the ones the document asked for.
  // A peer that cannot verify a digest reports the asset unreachable, so a contradictory
  // pair is not a document a reader may draw from.
  const uriDigest = digestOfUri(asset.uri);
  if (uriDigest && asset.sha256 !== undefined && (!isSha256Hex(asset.sha256) || String(asset.sha256).trim().toLowerCase() !== uriDigest)) {
    issues.push({
      path: `${path}.sha256`,
      message: '`sha256` does not match the digest the `uri` names',
      severity: 'error',
    });
  } else if (!uriDigest && asset.sha256 !== undefined && !isSha256Hex(asset.sha256)) {
    issues.push({
      path: `${path}.sha256`,
      message: '`sha256` must be 64 lowercase hex characters',
      severity: 'error',
    });
  }

  if (isDigestUri(asset.uri) && !isNonEmptyString(asset.id)) {
    // The digest says *which* bytes, never *where* (§5.3). A reader resolves it through the
    // serving peer's byte route (§5.1), and the `id` is what names that path — so a digest
    // asset with no id is one nobody can fetch.
    issues.push({
      path: `${path}.id`,
      message: 'a `sha256:` uri is resolved through the peer\'s byte route, which needs an `id` to name it',
      severity: 'warning',
    });
  }

  if (asset.kind !== undefined && !ASSET_KINDS.has(String(asset.kind))) {
    // `PROTOCOL.md` §5: a peer must **not** refuse an asset for an unrecognised `kind`, since
    // the vocabulary is open — the SHOULD is on the producer, not a gate on the reader. So an
    // unknown kind is a warning: the asset is usable, and a reader that cannot place it draws
    // its own stand-in rather than dropping what it was handed.
    issues.push({
      path: `${path}.kind`,
      message: `unrecognised kind "${asset.kind}"; a view will draw it as its own stand-in`,
      severity: 'warning',
    });
  }

  if (asset.source !== undefined && !ASSET_SOURCES.has(String(asset.source))) {    issues.push({
      path: `${path}.source`,
      message: `unknown source "${asset.source}"; expected "holder" or "agent"`,
      severity: 'error',
    });
  }

  // A kind that disagrees with the URI is not fatal — a peer may know better than
  // the extension — but it usually means a producer forgot to set `kind`, and a
  // view that trusts it will render the wrong thing.
  if (isNonEmptyString(asset.uri) && asset.kind !== undefined) {
    const inferred = inferAssetKind(String(asset.uri), String(asset.mediaType ?? ''));
    if (ASSET_KINDS.has(String(asset.kind)) && inferred !== 'unknown' && inferred !== asset.kind) {
      issues.push({
        path: `${path}.kind`,
        message: `kind "${asset.kind}" disagrees with the URI, which looks like "${inferred}"`,
        severity: 'warning',
      });
    }
  }

  for (const key of ['angle', 'distance']) {
    if (asset[key] !== undefined && !isFiniteNumber(asset[key])) {
      issues.push({ path: `${path}.${key}`, message: `\`${key}\` must be a finite number`, severity: 'error' });
    }
  }

  for (const key of ['width', 'height']) {
    if (asset[key] !== undefined && (!isFiniteNumber(asset[key]) || (asset[key] as number) < 0)) {
      issues.push({ path: `${path}.${key}`, message: `\`${key}\` must be a number of 0 or more`, severity: 'error' });
    }
  }

  if (asset.createdAt !== undefined && !isTimestamp(asset.createdAt)) {
    issues.push({
      path: `${path}.createdAt`,
      message: '`createdAt` must be an ISO-8601 timestamp',
      severity: 'error',
    });
  }

  if (asset.bytes !== undefined && (!isFiniteNumber(asset.bytes) || asset.bytes < 0)) {
    issues.push({ path: `${path}.bytes`, message: '`bytes` must be a number of 0 or more', severity: 'error' });
  }

  // The scale is a view hint, so a wrong one is not fatal — but a *meaningless* one is
  // worth reporting, because a view that trusted it would draw nothing. Only the three
  // steps the protocol names are accepted; anything else is refused rather than rounded,
  // since silently reading `3` as `2` hides a producer's mistake behind a plausible size.
  if (asset.scale !== undefined && !ASSET_SCALES.includes(asset.scale as never)) {
    issues.push({
      path: `${path}.scale`,
      message: `\`scale\`, when given, must be one of ${ASSET_SCALES.join(', ')}`,
      severity: 'error',
    });
  }

  return issues;
}

/** Validate one conversation message. */
export function validateMessage(message: unknown, indexPath: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const path = indexPath;

  if (!isPlainObject(message)) {
    return [{ path, message: 'a message must be an object', severity: 'error' }];
  }

  if (!isNonEmptyString(message.text)) {
    // The merge drops a message with no text, so a producer sending one is
    // silently doing nothing. Worth reporting rather than leaving them puzzled.
    issues.push({ path: `${path}.text`, message: 'a message needs non-empty `text`', severity: 'error' });
  }

  if (message.role !== undefined && !MESSAGE_ROLES.has(String(message.role))) {
    issues.push({
      path: `${path}.role`,
      message: `unknown role "${message.role}"; expected one of ${[...MESSAGE_ROLES].join(', ')}`,
      severity: 'error',
    });
  }

  if (message.id !== undefined && !isNonEmptyString(message.id)) {
    issues.push({ path: `${path}.id`, message: '`id`, when given, must not be empty', severity: 'error' });
  }

  if (message.createdAt !== undefined && !isTimestamp(message.createdAt)) {
    issues.push({
      path: `${path}.createdAt`,
      message: '`createdAt` must be an ISO-8601 timestamp',
      severity: 'error',
    });
  }

  return issues;
}

/**
 * Validate the agent-owned `state` block, from `PROTOCOL.md` §2.
 *
 * The holder never writes this, so the only places it is checked are a document on its way
 * to an agent and an agent's own reply. A `phase` outside the four is an error because the
 * vocabulary is closed — a view has to draw one of four marks — while `since` and `detail`
 * are informational and are only checked for their type.
 */
export function validateState(state: unknown, path = 'state'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (state === undefined) return issues;
  if (!isPlainObject(state)) {
    return [{ path, message: '`state` must be an object', severity: 'error' }];
  }

  if (!AGENT_PHASES.has(String(state.phase))) {
    issues.push({
      path: `${path}.phase`,
      message: `unknown phase "${state.phase}"; expected one of ${[...AGENT_PHASES].join(', ')}`,
      severity: 'error',
    });
  }

  if (state.since !== undefined && !isTimestamp(state.since)) {
    issues.push({ path: `${path}.since`, message: '`since` must be an ISO-8601 timestamp', severity: 'error' });
  }

  if (state.detail !== undefined && typeof state.detail !== 'string') {
    issues.push({ path: `${path}.detail`, message: '`detail` must be a string', severity: 'error' });
  }

  return issues;
}

/**
 * Validate the `query` member, from `PROTOCOL.md` §6.
 *
 * Every member is checked for shape, and the vocabularies are closed: an unknown `kind` leaves
 * the holder unable to act, and an unknown `state` leaves it unable to tell an answered query
 * from an open one. A `fetch` without a `uri` is a query to fetch nothing, and a `match`
 * without a `pattern` is a search for nothing — refusals rather than warnings, because there is
 * no sensible thing for the holder to do with either.
 *
 * §6.3's `content` rules are enforced here as well as in the merge, because they are the rules
 * a *producer* must keep: `content` on a `requested` query is a holder answering a question it
 * has not been asked yet, and a reply the agent sends with `content` is an agent pretending to
 * be its own holder. Neither is a shape §6 allows.
 */
export function validateQueries(queries: unknown, path = 'query'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (queries === undefined) return issues;
  if (!Array.isArray(queries)) {
    return [{ path, message: '`query` must be an array', severity: 'error' }];
  }

  queries.forEach((query, index) => {
    const at = `${path}[${index}]`;
    if (!isPlainObject(query)) {
      issues.push({ path: at, message: 'a query must be an object', severity: 'error' });
      return;
    }

    if (!isNonEmptyString(query.id)) {
      issues.push({ path: `${at}.id`, message: 'a query needs a non-empty `id`', severity: 'error' });
    }

    if (!QUERY_KINDS.has(String(query.kind))) {
      issues.push({
        path: `${at}.kind`,
        message: `unknown kind "${query.kind}"; expected one of ${[...QUERY_KINDS].join(', ')}`,
        severity: 'error',
      });
    }

    if (!QUERY_STATES.has(String(query.state))) {
      issues.push({
        path: `${at}.state`,
        message: `unknown state "${query.state}"; expected one of ${[...QUERY_STATES].join(', ')}`,
        severity: 'error',
      });
    }

    if (query.kind === 'fetch' && !isNonEmptyString(query.uri)) {
      issues.push({ path: `${at}.uri`, message: 'a `fetch` query needs a `uri` to fetch', severity: 'error' });
    }

    if (query.kind === 'match' && !isNonEmptyString(query.pattern)) {
      issues.push({ path: `${at}.pattern`, message: 'a `match` query needs a `pattern` to search for', severity: 'error' });
    }

    if (query.uri !== undefined && !isNonEmptyString(query.uri)) {
      issues.push({ path: `${at}.uri`, message: '`uri`, when given, must not be empty', severity: 'error' });
    }

    if (query.pattern !== undefined && !isNonEmptyString(query.pattern)) {
      issues.push({ path: `${at}.pattern`, message: '`pattern`, when given, must not be empty', severity: 'error' });
    }

    if (query.deliver !== undefined && !QUERY_DELIVERS.has(String(query.deliver))) {
      issues.push({
        path: `${at}.deliver`,
        message: `unknown deliver "${query.deliver}"; expected one of ${[...QUERY_DELIVERS].join(', ')}`,
        severity: 'error',
      });
    }

    if (query.deliver === 'upload' && !isNonEmptyString(query.uploadUri)) {
      issues.push({
        path: `${at}.uploadUri`,
        message: '`deliver: "upload"` needs an `uploadUri` to POST to (§6.1)',
        severity: 'error',
      });
    }

    for (const key of ['why', 'detail', 'uploadUri']) {
      if (query[key] !== undefined && typeof query[key] !== 'string') {
        issues.push({ path: `${at}.${key}`, message: `\`${key}\` must be a string`, severity: 'error' });
      }
    }

    // §6.3: `content` is the holder's answer, so it cannot appear on a query still `requested`.
    // A holder that has the answer says so by moving the `state`; leaving the state open while
    // attaching the bytes is two contradictory statements about the same query.
    if (query.content !== undefined) {
      if (query.state === 'requested') {
        issues.push({
          path: `${at}.content`,
          message: '`content` is an answer: it cannot appear on a `requested` query (§6.3)',
          severity: 'error',
        });
      }
      issues.push(...validateQueryContent(query.content, `${at}.content`));
    }
  });

  return issues;
}

/**
 * Validate §6.3's `content` member — the holder's answer, in one member for both kinds.
 *
 * The two vocabularies are checked for type rather than for meaning: a `matches` list on a
 * `fetch` is odd but harmless, and refusing it would be this validator inventing a rule §6.3
 * does not state. What *is* refused is a `content` that carries no answer at all — an object
 * with neither bytes nor matches, which says "here is your answer" and hands over nothing.
 */
export function validateQueryContent(content: unknown, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!isPlainObject(content)) {
    return [{ path, message: '`content` must be an object', severity: 'error' }];
  }

  for (const key of ['contentType', 'base64', 'text']) {
    if (content[key] !== undefined && typeof content[key] !== 'string') {
      issues.push({ path: `${path}.${key}`, message: `\`${key}\` must be a string`, severity: 'error' });
    }
  }

  if (content.bytes !== undefined && (!isFiniteNumber(content.bytes) || (content.bytes as number) < 0)) {
    issues.push({ path: `${path}.bytes`, message: '`bytes` must be a non-negative number', severity: 'error' });
  }

  if (content.matches !== undefined) {
    if (!Array.isArray(content.matches)) {
      issues.push({ path: `${path}.matches`, message: '`matches` must be an array', severity: 'error' });
    } else {
      content.matches.forEach((match, index) => {
        const at = `${path}.matches[${index}]`;
        if (!isPlainObject(match)) {
          issues.push({ path: at, message: 'a match must be an object', severity: 'error' });
          return;
        }
        if (!isNonEmptyString(match.uri)) {
          issues.push({ path: `${at}.uri`, message: 'a match needs the `uri` it matched', severity: 'error' });
        }
        if (match.bytes !== undefined && (!isFiniteNumber(match.bytes) || (match.bytes as number) < 0)) {
          issues.push({ path: `${at}.bytes`, message: '`bytes` must be a non-negative number', severity: 'error' });
        }
      });
    }
  }

  // An answer with nothing in it is the one shape worth refusing: `content` exists to carry
  // bytes or matches, and an empty object would let a holder say `fulfilled` while handing
  // over nothing, which reads to the agent exactly like an answer that never arrived.
  const carriesNothing =
    content.base64 === undefined && content.text === undefined && content.matches === undefined;
  if (carriesNothing) {
    issues.push({
      path,
      message: '`content` must carry something: `base64`, `text` or `matches` (§6.3)',
      severity: 'error',
    });
  }

  return issues;
}

/** Validate the protocol keys of a config. View keys are never enforced. */
export function validateProtocolConfig(config: unknown, path = 'config'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (config === undefined) return issues;
  if (!isPlainObject(config)) {
    return [{ path, message: '`config` must be an object', severity: 'error' }];
  }

  for (const key of PROTOCOL_CONFIG_KEYS) {
    if (config[key] === undefined) continue;
    if (key === 'agentUri') {
      if (typeof config[key] !== 'string') {
        issues.push({ path: `${path}.agentUri`, message: '`agentUri` must be a string', severity: 'error' });
      }
      continue;
    }
    if (key === 'autoPoll') {
      if (typeof config[key] !== 'boolean') {
        issues.push({ path: `${path}.autoPoll`, message: '`autoPoll` must be a boolean', severity: 'error' });
      }
      continue;
    }
    // pollMs
    if (!isFiniteNumber(config[key]) || (config[key] as number) <= 0) {
      issues.push({ path: `${path}.pollMs`, message: '`pollMs` must be a positive number', severity: 'error' });
    }
  }

  // §11 lists a non-protocol key as a warning rather than a refusal, and §1.2 is why: a view
  // MAY put anything it likes in `config`, so the keys this board itself writes (`radius`,
  // `layout`, …) are legitimate and must not be flagged. What is left is a key no side claims —
  // usually a typo, or a key an agent invented, and either way worth naming once.
  for (const key of Object.keys(config)) {
    if (PROTOCOL_CONFIG_KEYS.includes(key as keyof NudelblaseConfig)) continue;
    if (VIEW_CONFIG_KEYS.includes(key as keyof ViewConfig)) continue;
    issues.push({
      path: `${path}.${key}`,
      message: `\`${key}\` is neither a protocol key nor a view key`,
      severity: 'warning',
    });
  }

  return issues;
}

/**
 * Validate a whole nudelblase, as a holder sends it.
 *
 * `version` is checked for readability and major compatibility separately, because
 * the two failures mean different things: an unreadable version is a malformed
 * document, while a readable but foreign major is a well-formed document from a
 * peer this implementation cannot work with.
 */
export function validateNudelblase(input: unknown, against?: ProtocolVersion): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (!isPlainObject(input)) {
    return { ok: false, issues: [{ path: '', message: 'a nudelblase must be an object', severity: 'error' }] };
  }

  const candidate = input as Partial<Nudelblase>;

  if (!isNonEmptyString(candidate.id)) {
    issues.push({ path: 'id', message: 'a nudelblase needs a non-empty `id`', severity: 'error' });
  }

  const parsed = parseVersion(String(candidate.version ?? ''));
  if (!parsed) {
    issues.push({
      path: 'version',
      message: `\`version\` must be a semver string, e.g. "${PROTOCOL_VERSION_STRING}"`,
      severity: 'error',
    });
  } else {
    // The comparison routes through the protocol's own rule rather than a bare major compare,
    // so the pre-1.0 `major.minor` contract (PROTOCOL.md section 10) holds here too: while the
    // major is 0 a minor bump MAY break a peer, and a validator that waved `0.2.0` through
    // would accept a shape this build may misread.
    if (against !== undefined && !isCompatible(String(candidate.version), against)) {
      issues.push({
        path: 'version',
        message: describeIncompatibility(String(candidate.version)),
        severity: 'error',
      });
    }
  }
  for (const key of ['x', 'y']) {
    if (!isFiniteNumber(candidate[key])) {
      issues.push({ path: key, message: `\`${key}\` must be a finite number`, severity: 'error' });
    }
  }

  if (!isPlainObject(candidate.conversation)) {
    issues.push({ path: 'conversation', message: '`conversation` must be an object', severity: 'error' });
  } else if (!Array.isArray(candidate.conversation.messages)) {
    issues.push({
      path: 'conversation.messages',
      message: '`conversation.messages` must be an array',
      severity: 'error',
    });
  } else {
    candidate.conversation.messages.forEach((message, index) => {
      issues.push(...validateMessage(message, `conversation.messages[${index}]`));
    });
    const ids = candidate.conversation.messages.map((m) => m?.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) {
      issues.push({
        path: 'conversation.messages',
        message: 'message ids must be unique; a duplicate makes a merge unpredictable',
        severity: 'warning',
      });
    }
  }

  if (!Array.isArray(candidate.assets)) {
    issues.push({ path: 'assets', message: '`assets` must be an array', severity: 'error' });
  } else {
    candidate.assets.forEach((asset, index) => {
      issues.push(...validateAsset(asset, `assets[${index}]`));
    });
    const ids = candidate.assets.map((a) => a?.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) {
      issues.push({
        path: 'assets',
        message: 'asset ids must be unique; a duplicate would be updated instead of added',
        severity: 'warning',
      });
    }
  }

  issues.push(...validateProtocolConfig(candidate.config));
  issues.push(...validateState(candidate.state));
  issues.push(...validateQueries(candidate.query));

  return { ok: !issues.some((issue) => issue.severity === 'error'), issues };
}

/**
 * Validate a reply from an agent.
 *
 * A reply is a patch, so almost everything is optional — including the whole
 * object. What matters is that nothing it carries is malformed, and that it does
 * not try to change what the holder owns.
 */
export function validateReply(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];

  // A reply that changes nothing is the normal "I have nothing to add" answer, and
  // an empty body parses to this, so it must not be treated as malformed.
  if (input === undefined || input === null) return { ok: true, issues };
  if (!isPlainObject(input)) {
    return { ok: false, issues: [{ path: '', message: 'a reply must be an object', severity: 'error' }] };
  }

  const reply = input as ReplyPatch;

  // Position and identity belong to the holder: the merge drops them, so a reply
  // that sets them is not dangerous, but it does mean the author has misunderstood
  // the protocol and is likely to be surprised later.
  for (const key of ['x', 'y', 'id', 'version'] as const) {
    if (reply[key] !== undefined) {
      issues.push({
        path: key,
        message: `a reply cannot set \`${key}\`; it belongs to the holder and is ignored`,
        severity: 'warning',
      });
    }
  }

  if (reply.conversation !== undefined) {
    if (!isPlainObject(reply.conversation)) {
      issues.push({ path: 'conversation', message: '`conversation` must be an object', severity: 'error' });
    } else if (reply.conversation.messages !== undefined) {
      if (!Array.isArray(reply.conversation.messages)) {
        issues.push({
          path: 'conversation.messages',
          message: '`conversation.messages` must be an array',
          severity: 'error',
        });
      } else {
        reply.conversation.messages.forEach((message, index) => {
          issues.push(...validateMessage(message, `conversation.messages[${index}]`));
        });
      }
    }
  }

  if (reply.assets !== undefined) {
    if (!Array.isArray(reply.assets)) {
      issues.push({ path: 'assets', message: '`assets` must be an array', severity: 'error' });
    } else {
      reply.assets.forEach((asset, index) => {
        issues.push(...validateAsset(asset, `assets[${index}]`, { requireId: false }));
      });
    }
  }

  if (reply.config !== undefined) {
    issues.push(...validateProtocolConfig(reply.config));
    if (isPlainObject(reply.config)) {
      for (const key of REPLY_RESERVED_CONFIG_KEYS) {
        if (reply.config[key] !== undefined) {
          issues.push({
            path: `config.${key}`,
            message: `a reply cannot set \`${key}\`; the merge discards it`,
            severity: 'warning',
          });
        }
      }
    }
  }

  // `state` is the one member a reply *may* set that the holder never writes (§2), so an
  // agent's phase is checked for shape here rather than refused as the holder's key.
  if (reply.state !== undefined) {
    issues.push(...validateState(reply.state, 'state'));
  }

  // Like an asset, a request an agent adds may omit nothing but its own `id`... which it may
  // not: a request the holder cannot key would append a twin on every poll, so an idless one
  // is refused rather than quietly assigned one.
  if (reply.query !== undefined) {
    issues.push(...validateQueries(reply.query));
  }

  return { ok: !issues.some((issue) => issue.severity === 'error'), issues };
}

/** Assert a validated result, throwing a message that names every defect. */
export function assertValid(result: ValidationResult, what = 'document'): void {
  if (result.ok) return;
  const detail = result.issues
    .filter((issue) => issue.severity === 'error')
    .map((issue) => `  ${issue.path || '<root>'}: ${issue.message}`)
    .join('\n');
  throw new Error(`${what} does not conform to the nudelblase protocol:\n${detail}`);
}

/** A one-line human summary of a result, for a CLI or a log. */
export function describeResult(result: ValidationResult, what = 'document'): string {
  if (result.ok && result.issues.length === 0) return `${what}: OK`;
  const errors = result.issues.filter((issue) => issue.severity === 'error').length;
  const warnings = result.issues.length - errors;
  const head = `${what}: ${result.ok ? 'OK' : 'INVALID'}${errors ? ` — ${errors} error(s)` : ''}${
    warnings ? `${errors ? ',' : ' —'} ${warnings} warning(s)` : ''
  }`;
  return [head, ...result.issues.map((issue) => `  [${issue.severity}] ${issue.path || '<root>'}: ${issue.message}`)].join(
    '\n',
  );
}

/** Convenience: validate an asset list on its own. */
export function validateAssets(assets: unknown): ValidationResult {
  if (!Array.isArray(assets)) {
    return { ok: false, issues: [{ path: 'assets', message: '`assets` must be an array', severity: 'error' }] };
  }
  const issues = assets.flatMap((asset, index) => validateAsset(asset, `assets[${index}]`));
  return { ok: !issues.some((issue) => issue.severity === 'error'), issues };
}

/** Convenience: validate a single message. Exported so an agent can check its own. */
export function validateOneMessage(message: unknown): ValidationResult {
  const issues = validateMessage(message as ConversationMessage, 'message');
  return { ok: !issues.some((issue) => issue.severity === 'error'), issues };
}

/** Re-exported so a consumer needs one import for the whole protocol surface. */
export type { Asset, Nudelblase, ReplyPatch };

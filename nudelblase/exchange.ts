/**
 * The protocol's exchange channel: what an agent may answer with, and how that
 * answer is merged back into the nudelblase the holder sent.
 *
 * This is protocol, not board. The rules below are the contract an agent is
 * written against — "receive a nudelblase, work on it, return it changed" only
 * means something if both sides agree on what a reply may change and what it may
 * not. Keeping them here is what lets an agent be implemented against the realm
 * alone, with no board in sight.
 *
 * ## What the holder sends, and what comes back
 *
 * The holder POSTs the **whole** nudelblase and receives a **partial** one
 * (`ReplyPatch`). A patch is the point: an agent that only has something to say
 * sends `conversation` and nothing else, and does not have to reconstruct the
 * assets it did not touch.
 *
 * ## What a reply may not change
 *
 * A reply is merged, never applied. Three things survive even if the reply sets
 * them, because they belong to the holder rather than to the agent:
 *
 *   - **position** (`x`, `y`) — an agent that could move a nudelblase around would
 *     be unusable: the user's arrangement is not the agent's to rearrange;
 *   - **identity and version** (`id`, `version`) — a reply answers about the thing
 *     that was sent, and cannot claim to be something else;
 *   - **the reserved config keys** (`REPLY_RESERVED_CONFIG_KEYS`) — `locked` and
 *     `opacity` are how the holder has chosen to keep it, and an agent overriding
 *     them would be able to make itself un-dismissable.
 *
 * ## Idempotence
 *
 * Merging the same reply twice must change nothing. A holder polls, so an agent
 * will repeat itself — the reference agent answers with the same note on every
 * tick. Without idempotence the conversation would grow without bound and the
 * asset list would fill with twins. Both merge rules are therefore written to be
 * repeatable: messages dedupe by id *and* by what was said, and assets update in
 * place when the reply names an id that already exists.
 */
import {
  normalizeAssetScale,
  type Asset,
  type ConversationMessage,
  type MessageRole,
  type Nudelblase,
  type NudelblaseConfig,
} from './model.ts';

/**
 * The shape an agent is allowed to answer with. Every field is optional: a reply
 * carries what changed, not a whole nudelblase.
 */
export interface ReplyPatch {
  id?: string;
  version?: string;
  x?: number;
  y?: number;
  conversation?: { messages?: Array<Partial<ConversationMessage>> };
  assets?: Array<Partial<Asset>>;
  config?: Partial<NudelblaseConfig>;
}

/**
 * Config keys a reply may never set, even if it sends them.
 *
 * These are the holder's own: `locked` keeps a nudelblase where the user put it,
 * and `opacity` is a display choice. An agent able to clear `locked` could defeat
 * the user's explicit instruction to leave it alone.
 */
export const REPLY_RESERVED_CONFIG_KEYS: ReadonlyArray<keyof NudelblaseConfig> = [
  'locked',
  'opacity',
];

/**
 * Is this value a list a reply may be read from?
 *
 * Guards every list a reply can carry. Without it a reply that sends a string
 * where a list belongs is iterated character by character — `'nope'` would become
 * four junk assets — which is the opposite of merging leniently. A reply that gets
 * this wrong is ignored here rather than trusted, because validating it is the
 * agent's job, not the holder's.
 */
function replyList<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/** A short, collision-resistant id, so a peer can mint one without a dependency. */
export function newId(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${random}`;
}

/**
 * Union two message lists by id, keeping the holder's order and appending what is
 * new.
 *
 * Ids are deduped, and so is the text: an agent is not obliged to give its notes
 * stable ids, and one that re-sends the same sentence every tick would otherwise
 * grow the conversation on every poll. Comparing `role` plus `text` makes a
 * repeat reply a no-op, which is what makes polling safe.
 */
export function mergeMessages(
  base: ConversationMessage[],
  incoming: Partial<ConversationMessage>[] | undefined,
): ConversationMessage[] {
  const incomingMessages = replyList<Partial<ConversationMessage>>(incoming);
  if (incomingMessages.length === 0) return base;

  const seen = new Set(base.map((message) => message.id));
  const said = new Set(base.map((message) => `${message.role}\u0000${message.text}`));
  const merged = [...base];

  for (const message of incomingMessages) {
    if (typeof message?.text !== 'string') continue;

    const role: MessageRole =
      message.role === 'agent' || message.role === 'system' ? message.role : 'user';
    const fingerprint = `${role}\u0000${message.text}`;
    const id = message.id ?? newId('msg');

    if (seen.has(id) || said.has(fingerprint)) continue;
    seen.add(id);
    said.add(fingerprint);
    merged.push({
      id,
      role,
      text: message.text,
      createdAt: message.createdAt ?? new Date().toISOString(),
    });
  }

  return merged;
}

/**
 * Union two asset lists by id, with the reply winning.
 *
 * A reply that names an id already present is an *update* to that asset, not a
 * second asset — which is how an agent says "the thing I hung is now ready" by
 * sending the same id with a new `note` or `uri`. Anything unnamed is appended,
 * so the holder's existing assets keep their order.
 */
export function mergeAssets(base: Asset[], incoming: Partial<Asset>[] | undefined): Asset[] {
  const incomingAssets = replyList<Partial<Asset>>(incoming);
  if (incomingAssets.length === 0) return base;

  const byId = new Map(base.map((asset) => [asset.id, asset]));
  const order = base.map((asset) => asset.id);
  // An asset *is* its URI, so a repeat naming the same URI is the *same* asset.
  // Matching by URI as well as by id is what makes a polling agent safe: an agent
  // that re-attaches the same picture every tick would otherwise fill the ring with
  // twins, having no way to know the id the holder assigned.
  const byUri = new Map(base.map((asset) => [asset.uri, asset]));

  for (const candidate of incomingAssets) {
    const existing =
      (candidate?.id ? byId.get(candidate.id) : undefined) ??
      (typeof candidate?.uri === 'string' ? byUri.get(candidate.uri) : undefined);

    // An asset that cannot say where its bytes live is not an asset: `uri: 7` would
    // otherwise become the string "7", manufacturing an unaddressable asset out of a
    // type error. An *update* may omit the URI freely — it inherits the one already
    // there — so only creation is strict, and only about this: judging the rest is
    // the agent's job, not the holder's.
    if (!existing && typeof candidate?.uri !== 'string') continue;
    if (existing) {
      byId.set(existing.id, normalizeAssetReply(candidate, existing));
      continue;
    }
    const created = normalizeAssetReply(candidate);
    byId.set(created.id, created);
    order.push(created.id);
  }

  return order.map((id) => byId.get(id)).filter((asset): asset is Asset => Boolean(asset));
}

/**
 * Fill an asset in from a reply, keeping what the reply left out.
 *
 * `fallback` is the asset being updated, when there is one: a reply that changes
 * only the `note` must not blank the `uri` or reset the angle, since the protocol
 * says a patch carries what changed rather than a whole asset.
 */
function normalizeAssetReply(candidate: Partial<Asset>, fallback?: Asset): Asset {
  const uri = String(candidate.uri ?? fallback?.uri ?? '');
  return {
    id: candidate.id ?? fallback?.id ?? newId('ast'),
    kind: candidate.kind ?? fallback?.kind ?? 'unknown',
    uri,
    label: candidate.label ?? fallback?.label ?? uri.split('/').pop() ?? 'asset',
    angle: Number(candidate.angle ?? fallback?.angle ?? 0),
    distance: Number(candidate.distance ?? fallback?.distance ?? 0),
    width: Number(candidate.width ?? fallback?.width ?? 0),
    height: Number(candidate.height ?? fallback?.height ?? 0),
    source: candidate.source === 'user' ? 'user' : (fallback?.source ?? 'agent'),
    createdAt: candidate.createdAt ?? fallback?.createdAt ?? new Date().toISOString(),
    ...(candidate.note ?? fallback?.note ? { note: candidate.note ?? fallback?.note } : {}),
    ...(candidate.mediaType ?? fallback?.mediaType
      ? { mediaType: candidate.mediaType ?? fallback?.mediaType }
      : {}),
    ...(candidate.scale ?? fallback?.scale
      ? { scale: normalizeAssetScale(candidate.scale ?? fallback?.scale) }
      : {}),
    ...(candidate.bytes ?? fallback?.bytes ? { bytes: candidate.bytes ?? fallback?.bytes } : {}),
  };
}

/**
 * Merge a reply into the nudelblase it answers.
 *
 * Position, identity and version survive, the reserved config keys survive, and
 * the conversation and asset lists are unioned. A null, empty or unreadable reply
 * returns the nudelblase unchanged, so a peer that answers `204` or with nonsense
 * is a no-op rather than an error.
 *
 * The result is the protocol's answer, not the board's: an asset a reply appended
 * is positioned however the reply placed it (`distance: 0` when it said nothing).
 * Arranging assets around the centre is a *view* concern and happens after this,
 * in the board — the protocol must not require a layout to merge.
 */
export function mergeReply(
  nudelblase: Nudelblase,
  reply: ReplyPatch | null | undefined,
): Nudelblase {
  if (!reply || typeof reply !== 'object') return nudelblase;

  // A reply's `config` is whatever the agent sent. Spreading a string would mint a
  // key per character, so only a plain object is read; anything else is ignored and
  // the holder's config stands.
  const patchSource =
    reply.config && typeof reply.config === 'object' && !Array.isArray(reply.config)
      ? reply.config
      : {};
  const configPatch: Partial<NudelblaseConfig> = { ...patchSource };
  for (const key of REPLY_RESERVED_CONFIG_KEYS) delete configPatch[key];

  // `conversation` may be a scalar too; reading a field off it would throw, and a
  // holder must never be broken by a bad reply.
  const conversation = reply.conversation;
  const replyMessages =
    conversation && typeof conversation === 'object' && !Array.isArray(conversation)
      ? (conversation as { messages?: unknown }).messages
      : undefined;

  return {
    ...nudelblase,
    // Identity and position are the holder's, whatever the reply claims.
    id: nudelblase.id,
    x: nudelblase.x,
    y: nudelblase.y,
    version: nudelblase.version,
    conversation: {
      ...nudelblase.conversation,
      messages: mergeMessages(
        nudelblase.conversation.messages,
        replyMessages as Partial<ConversationMessage>[] | undefined,
      ),
    },
    assets: mergeAssets(nudelblase.assets, reply.assets),
    config: { ...nudelblase.config, ...configPatch },
  };
}

/** Convenience for an agent attaching an asset by URI. */
export function replyAsset(uri: string, note?: string): Partial<Asset> {
  return { uri, source: 'agent', ...(note ? { note } : {}) };
}

/** Convenience for an agent note in the conversation. */
export function replyMessage(text: string): Partial<ConversationMessage> {
  return { id: newId('msg'), role: 'agent', text, createdAt: new Date().toISOString() };
}

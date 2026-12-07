# Bubble document

The board is an infinite 2D plane holding many **Bubbles**. This capability is the
shape of a Bubble itself — the JSON-canvas-like document the user asked for.

## The shape

A Bubble is a positioned node with three payload keys. The types are
`app/src/board/model.ts#Bubble`; this is what they mean.

| Key | What it is |
| --- | --- |
| `id`, `x`, `y` | Identity and position of the **conversation centre** on the plane. |
| `conversation` | Always at the centre. An ordered list of `ConversationMessage`. |
| `assets` | The items *hanging* around that centre. |
| `config` | Per-Bubble settings, including the agent it talks to. |
| `agent` | Our last exchange with that agent. Runtime state, not user content. |

## Why assets are polar, not absolute

An asset stores `angle` + `distance` (`app/src/board/model.ts#Asset`) — a ray and a
length from the conversation centre — rather than an `x`/`y` offset. That is what makes
an asset actually *hang*: move the Bubble and every asset moves with it, resize the
Bubble and the ring carries them along. Absolute offsets would strand them the moment
the centre moved, which is precisely the behaviour the word "hanging" rules out.

`distance` is measured in board pixels at zoom 1, so the arrangement is a property of
the document and not of the current camera.

## The conversation is deliberately slim

`app/src/board/model.ts#Conversation` holds only `messages`. There is no tool trace, no
token accounting, no streaming state and no system prompt. The intended usage is a
handful of lines: the user throws in one or two assets, says one or two things, and the
agent answers with at most a "working on it" and a "here is what I added". A structure
that *can* express a CLI transcript would drift into being one.

## `config` carries the agent binding

`app/src/board/model.ts#BubbleConfig` includes `agentUrl`, `pollMs` and `autoPoll`.
Because each Bubble names its own agent, two Bubbles on the same board can be served by
different agents — one local, one remote — and neither knows the other exists. An empty
`agentUrl` means no agent is attached, which is the default
(`app/src/board/model.ts#DEFAULT_BUBBLE_CONFIG`).

## Guarantees

- **A Bubble always has all three payload keys** and a fully populated `config`; partial
  input is completed by `app/src/board/factory.ts#createBubble`, never left half-formed.
- **A new Bubble's conversation starts empty but present**, so a caller can append to
  `conversation.messages` without a nil check.
- **Asset kind is inferred, not demanded**, from the mime type when there is one and
  from the URL or file name otherwise
  (`app/src/board/model.ts#inferAssetKind`). A URL we cannot classify is `file`, and a
  blank one is `unknown` — never an exception, because a drop must always land.
- **An agent-added asset is marked `source: 'agent'`**, so the view can distinguish what
  a human hung there from what an agent did.

## Proven by

`tests/board-model.test.mjs` for kind inference. The shape itself is proven indirectly by
every other spec that builds a Bubble.

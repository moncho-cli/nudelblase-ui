# Conversation panel

The conversation sits at the centre of a Bubble and is the Bubble's main face. It is
deliberately the slimmest thing that can still be called a conversation.

## What it shows

`app/src/board/ConversationPanel.tsx#ConversationPanel` renders
`conversation.messages` in order and a composer beneath them. Nothing else: no tool
calls, no thinking trace, no token meter, no diff view.

That restraint is the point. The intended use is that a user throws a couple of assets
and a sentence at a Bubble, and the agent answers with at most a couple of lines —
"working on it", then "added `chart.png`". A panel that *could* render a CLI transcript
would eventually be used as one, and the board would stop reading as a board of Bubbles
and start reading as a terminal with decorations.

## Roles and styling

`app/src/board/model.ts#MessageRole` is `user | agent | system`. The role decides the
alignment and tint, so a glance at the panel shows who said what without reading it. The
Bubble's `config.tint` (`app/src/board/model.ts#BubbleConfig`) drives the accent, which is
what makes two Bubbles visibly different at a glance — important when a board holds many
and each is served by a different agent.

## Sending

The composer dispatches an append action carrying the text and the `user` role. The
reducer is the only writer of the message list, so a user line typed while an agent reply
is being merged cannot interleave into the same position twice.

## At a distance

Because a Bubble is drawn at three levels of detail (`app/src/board/model.ts#lodFor`),
the panel is not always shown in full. Zoomed far out, the Bubble is a dot or a chip;
zoomed in, the panel is the real thing. The panel is therefore written to be *read at
1:1* and not to be legible when tiny — the level of detail handles that, instead of
font-scaling the text into unreadability.

## Proven by

`tests/board-model.test.mjs#appends a conversation message with the requested role`, and
the agent merge suite for the inbound side.

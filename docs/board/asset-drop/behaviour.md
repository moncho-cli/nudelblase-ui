# Asset drop

Dropping a file onto the board hangs it on the nearest nudelblase as an asset.

## The asset is a URI, so the board has to serve the bytes

An asset is addressed by `uri`, and whoever creates one is responsible for serving
it. When the user drops a file the *board* is the creator, so the bytes are POSTed to
the board's own content route (`api/content-store.js#putContent`) and the nudelblase
records the `/api/content/<id>` URI that comes back.

This replaced a design that kept the bytes in the browser and recorded a `blob:`
URL. That URL is scoped to the document that created it, so the asset rendered in
the tab that dropped it and was **unreachable to every other peer**: an agent that
received the nudelblase had a URI it could not fetch. Storage-local convenience had
quietly broken the protocol's own guarantee that an asset is resolvable. Serving
bytes at a stable route is what makes a nudelblase with a dropped file portable.

The consequence worth stating: a dropped asset now requires the board's server to be
running. A board with no server cannot publish bytes, so the drop is refused rather
than recorded as an asset that will never load. The upload failing leaves the board
unchanged, which is honest — a hanging asset that can never resolve is worse.

`app/src/board/uploadStore.ts#uploadAssetFile` performs the upload;
`app/src/board/uploadStore.ts#isContentId` mirrors the server's id alphabet so an id
the server would reject is never sent. That mirror is a shape check for early failure,
not the security boundary — `api/content-store.js#isContentId` re-checks and is the
gate that matters.

## Why the id is checked rather than sanitised

The id becomes a filename, and it arrives from the client. Anything outside the
alphabet is **rejected**, not cleaned up: a "repaired" traversal is still a traversal,
and a refusal is easier to reason about than a transformation nobody can test
exhaustively.

## What the user sees

`app/src/board/BubbleView.tsx#BubbleView` renders an asset by its `uri`.
`app/src/board/AssetView.tsx#AssetView` shows a **broken** state when a URI does not
resolve, rather than rendering nothing: an asset that is present in the document but
cannot be fetched is a fact about the world, and hiding it would make a broken asset
indistinguishable from one that was never added.

## The card takes the shape of what it shows

A card is drawn in the proportions of its media, not in a square
(`app/src/board/geometry.ts#assetAspect`). A wide chart stays wide, a portrait stays tall,
and the picture is shown whole — the old rule cropped every image to a square
(`object-fit: cover`), which on a chart discards exactly the ends the trend is read from.

The shape is *measured* where it can be: a loaded element's natural size outranks the
`width`/`height` a document records, because an SVG is free to declare a size its drawing
does not honour. Where the media says nothing, a per-kind shape stands in
(`app/src/board/geometry.ts#ASSET_ASPECT_BY_KIND`) rather than a square for everything —
a video is landscape and a document is a page.

What deliberately does **not** change is the layout. The *slot* a tile occupies stays
square (`app/src/board/geometry.ts#aspectBox`), so the ring's spacing, the radius a large
tile needs and the culling box are untouched; the card is simply the largest rectangle of
its own shape that fits the box the geometry already solved for. That containment is
proved, along with the row of ratios it holds for.

## Proven by

`tests/content-store.test.mjs` proves the route: bytes go in, the same bytes come back
with their media type, and an id that is not a safe filename is refused before it
reaches the filesystem.

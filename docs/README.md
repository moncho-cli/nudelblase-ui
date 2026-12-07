# Docs realm

This is the project's **behavioural contract**. The code says what the board *does*;
these documents say what it is *supposed* to do, and which test proves it.

## Layout

```
docs/
  README.md            <- you are here
  index.yaml           <- the registry of every spec
  <domain>/
    <capability>/
      behaviour.md     <- the prose contract
      spec.yaml        <- the machine-readable links
```

Current domains: **protocol** (the nudelblase definition and its channels — see
`PROTOCOL.md`), **board** (the document, the space, the interactions), **agent** (how a
nudelblase talks to its agent), **view** (the React surface).

## The two files

**`behaviour.md`** states behaviour in prose — what must be true, and *why* when the
why is not obvious. It refers to the implementation by reference, `path#symbol`, and
never restates an algorithm. An algorithm copied here is stale the moment the code
moves; a reference is not. If you find yourself describing a loop, describe instead
what the caller may rely on.

**`spec.yaml`** holds the machine-readable links the enforcement test reads:

```yaml
capability: bubble-layout
domain: board
summary: One line on what this capability is for.
code:
  - app/src/board/geometry.ts#reflowAssets
tests:
  - tests/board-model.test.mjs#spaces a reflowed ring evenly and starts at the top
```

- `code` entries are `path#symbol` and must name a symbol the file really exports.
- `tests` entries are `path#case name` and must match an `it('...')` literally.

## Rules

1. **One spec per capability**, in a semantic `<domain>/<capability>` directory.
2. **Every spec is registered** in `index.yaml`.
3. **No orphan specs and no orphan tests**: every spec directory is in the index, and
   every test file is referenced by at least one spec.
4. **No unreferenced source**: every source file that exports a symbol is referenced by
   at least one spec. A file that exports nothing cannot be referenced, so it is not
   required.
5. **Code is the truth.** When a spec and the code disagree, one of them is a bug. Fix
   whichever is wrong and leave the two agreeing.

`tests/docs-realm.test.js` enforces all of the above, so a spec that drifts fails the
suite rather than rotting quietly. Adding a capability therefore means writing both
files, registering the spec, and naming a test case — the test is what makes the
contract real.

## Adding a capability

1. Create `docs/<domain>/<capability>/behaviour.md` and `spec.yaml`.
2. Reference the implementing symbols and the proving test cases *by name*.
3. Add the spec path to `docs/index.yaml`.
4. Run `npm test` and let `docs-realm` tell you what is still dangling.

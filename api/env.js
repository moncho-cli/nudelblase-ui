/**
 * The board's own `.env`, loaded once at the entry points.
 *
 * There are two environment files in this project and they are not the same thing:
 *
 * - **`.env.moncho`** belongs to `moncho-cli` — *the agent*. It holds the provider key, the
 *   model and the context window, it is gitignored, and the runner sources it to configure the
 *   agent. Nothing in this project reads it.
 * - **`.env`** belongs to *this board*: the port it binds, the agent a new Bubble points at,
 *   where its data lives. This file is what loads it.
 *
 * `cp .env.example .env` is the whole setup; the example documents every variable below.
 *
 * Two properties are deliberate and both were checked rather than assumed:
 *
 * **A real environment variable wins.** `process.loadEnvFile` does not overwrite a variable
 * that is already set, so a token passed with `docker -e BLACKBOARD_AGENT_TOKEN=…` is not
 * silently replaced by a stale value on disk. That is the safe direction: the file fills gaps,
 * it does not overrule the person who started the process.
 *
 * **A missing file is not an error.** The board is expected to run with no `.env` at all —
 * every variable has a working default — so absence returns `false` rather than throwing.
 */
import { existsSync } from 'node:fs';

/**
 * Load `.env`, if it is there. Returns whether a file was read.
 *
 * `file` is a parameter rather than a constant so a test can point it at a scratch file; the
 * default is what the entry points get.
 */
export function loadEnvFile(file = '.env') {
  if (!existsSync(file)) return false;
  process.loadEnvFile(file);
  return true;
}

// Tests own their own environment. `node:test` sets `NODE_TEST_CONTEXT` in each test process,
// and a developer's local `.env` must not leak a real token into an assertion that expects
// none. So the auto-load is for the real entry points only; a test calls `loadEnvFile` itself.
if (!process.env.NODE_TEST_CONTEXT) loadEnvFile();

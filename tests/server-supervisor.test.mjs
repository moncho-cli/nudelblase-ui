/**
 * The server supervisor: the guarantee that the app keeps serving.
 *
 * `api/server.js` is a plain process — if it exits, nothing restarts it. The container
 * offers no boot hook (its entrypoint is the agent's own and a Monchofile may not declare
 * a CMD), so "always serving" is only true if something watches the server. `api/supervise.js`
 * is that something, and this is the proof: start it, kill the server underneath it, and
 * watch the port come back.
 *
 * The supervisor exports nothing — it is an entry point, like `app/src/main.tsx` — so this
 * case drives it as a real process rather than importing a function. It therefore binds an
 * ephemeral port and polls for readiness instead of sleeping, per the tests realm's rules.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { after, describe, it } from 'node:test';

/** A port nothing is listening on, so two runs never collide. */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.once('listening', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
    probe.listen(0, '127.0.0.1');
  });
}

/** Can something accept a connection on `port` right now? */
function listening(port) {
  return new Promise((resolve) => {
    const socket = createServer();
    socket.once('error', () => resolve(false));
    socket.once('listening', () => socket.close(() => resolve(true)));
    socket.listen(port, '127.0.0.1');
  });
}

/** Poll `check` until it is true, or fail after `timeoutMs`. */
async function until(check, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((ready) => setTimeout(ready, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** Kill a pid if it is still alive; a vanished process is not an error. */
function kill(pid, signal = 'SIGKILL') {
  try {
    process.kill(pid, signal);
  } catch {
    // already gone
  }
}

describe('server supervisor', () => {
  const supervisors = [];
  const servers = [];

  // The server the supervisor spawns is a *grandchild*: killing the supervisor does not
  // reach it, so every pid the supervisor reports is killed here too. Leaving one behind
  // would hold the port — and, before this cleanup, held the test runner open until the
  // suite timed out.
  after(() => {
    for (const supervisor of supervisors) kill(supervisor.pid);
    for (const pid of servers) kill(pid);
  });

  it('brings the server back after it exits, so the board keeps serving', async () => {
    const port = await freePort();
    const supervisor = spawn(process.execPath, ['api/supervise.js'], {
      env: { ...process.env, PORT: String(port), RESTART_MS: '150' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    supervisors.push(supervisor);

    // The supervisor logs `blackboard server started (pid N)` on every start; the pids
    // tell us the server really was replaced rather than merely still running. Only each
    // newly arrived chunk is scanned — matching the whole accumulated buffer would find
    // the same first line again on every later chunk and invent a restart.
    const started = [];
    let tail = '';
    supervisor.stdout.on('data', (chunk) => {
      tail += chunk.toString();
      const lines = tail.split('\n');
      tail = lines.pop() ?? '';
      for (const line of lines) {
        const match = /started \(pid (\d+)\)/.exec(line);
        if (match) {
          started.push(Number(match[1]));
          servers.push(Number(match[1]));
        }
      }
    });

    await until(() => listening(port), 5000, 'the server to start');
    await until(() => started.length >= 1, 2000, 'the first start to be logged');

    const firstPid = started[0];
    assert.ok(firstPid > 0, 'the supervisor must name the server it started');

    // Kill the server out from under the supervisor, exactly as a crash would.
    kill(firstPid);

    await until(() => started.length >= 2, 5000, 'the server to be restarted');
    assert.notEqual(started[1], firstPid, 'a fresh process must be started, not the dead one');
    await until(() => listening(port), 5000, 'the port to be served again');

    supervisor.kill('SIGTERM');
  });
});

# Unified ECLIPSE Runtime Integration Plan

## Current foundation

The unified platform runtime foundation is implemented on `feat/unified-platform-runtime-foundation`:

- Additive Neon tables for per-platform desired state and platform-scoped identity links.
- A lazy Neon-backed platform runtime store.
- A dependency-injected supervisor with independent Messenger/Discord transitions.
- Tests for independent lifecycle operations, serialized transitions, failure isolation, restoration, health checks, and platform validation.

The supervisor is intentionally not connected to either production bot yet. Each configured adapter must provide an explicit `stop(handle)` operation before it can be started; the supervisor rejects incomplete adapters before invoking their start function.

## Integration audit: blockers

### Messenger boundary

The current Messenger application is not a clean runtime module. Requiring `index.js` starts `initializeMessengerSession()` at module load. The same module also owns the Express/dashboard server, global process error handlers, watchdogs, MQTT recovery timers, schedulers, and shutdown logic.

Observed module-evaluation and runtime side effects (feature-branch source audit):

- The Express app binds the public `PORT` during module evaluation; the listen callback starts the process watchdog.
- `initializeMessengerSession()` is invoked directly at module scope. It restores the durable Facebook session, loads proxy/reaction/personality settings, then calls `attemptLogin()`.
- A 20-minute app-state persistence interval and a 60-second memory-monitor interval are created at module scope.
- Process-wide `uncaughtException`, `unhandledRejection`, `SIGTERM`, and `SIGINT` handlers are registered by the module.
- A successful Messenger login starts the MQTT listener, MQTT activity watchdog, Bible scheduler, Jaiden countdown restoration, Last Chamber restoration, Debate restoration, and cleanup scheduler.
- Login/proxy/MQTT recovery owns additional timeout handles. Message handlers also create delayed reaction, typing, nickname, countdown, and queue work.
- The active MQTT stop handle is retained in module state. The feature branch now has `detachActiveMessengerListener()`, and the dashboard disconnect route invokes it; the helper invalidates stale callbacks, clears MQTT/login/proxy retry timers, and calls the retained MQTT stop handle (with API fallbacks). Its regression coverage verifies listener detachment and the paused-login guard. This is still only a listener-detach boundary: it does not own or stop the full set of Messenger schedulers, message-handler delayed work, module-level intervals, or process-wide handlers.
- The existing `gracefulShutdown()` also stops shared traffic/game/scheduler services, closes SSE clients and the public HTTP server, closes Neon, and calls `process.exit()`.

Consequences:

- Importing the module from a new supervisor is not a safe way to start Messenger.
- Stopping the MQTT listener alone does not stop all Messenger-owned timers and background tasks.
- Calling the existing process-wide graceful shutdown would also close the dashboard server and Neon connection.
- The current module has no exported Messenger start/stop contract; a safe extraction needs an explicit ownership boundary, not just moving the existing call into a wrapper.

Required work before Messenger can be independently toggled:

1. Extract the dashboard/API server and shared infrastructure behind a stable application bootstrap boundary.
2. Extract Messenger startup into an explicit lifecycle adapter with no import-time side effects.
3. Inventory every Messenger-owned timer, interval, scheduler, listener, and callback; each must have an owned cleanup handle.
4. Implement a platform stop operation that stops only Messenger work and never logs out the Facebook session.
5. Prove start/stop/restart cycles do not duplicate MQTT listeners, schedulers, or callbacks.
6. Preserve the existing name resolver, `setnn`, commands, and Facebook session persistence unchanged during the extraction.

Do not call `gracefulShutdown()` for a Messenger-only OFF action.

### Resource ownership groundwork (2026-12-04)

A standalone `messengerResourceScope.js` utility and focused tests have been added. The scope:
- registers explicit async/sync disposers with bounded diagnostic labels;
- disposes in reverse acquisition order;
- continues cleanup after an individual disposer fails and returns structured errors;
- supports a fresh generation only after the prior generation has fully disposed;
- rejects new resources once disposal begins and makes completed disposal idempotent.

This is deliberately **not wired into `index.js` yet**. The next change must register real Messenger-owned resources at their acquisition sites and prove that their callbacks cannot recreate resources after the scope has begun stopping. Registering only the visible MQTT/login timers would create a false sense of complete cleanup, so the scope must not yet be exposed as a platform stop adapter.

### Discord boundary

The existing Discord project is a Python `discord.py` application launched by `python main.py`.

Audit findings:

- `main.py` starts an aiohttp health server in `setup_hook()`.
- That health server binds to the environment's `PORT`, so it would collide with the unified Node dashboard/API server if both ran in one Render service without a dedicated port/disable option.
- The Discord bot uses `database.py` with aiosqlite and a local `bot.db` file by default. It is not currently using the shared Neon database.
- The Discord Dockerfile is Python-based and installs ffmpeg, git, Deno, and the project's pinned yt-dlp fork. The current Messenger service is Node-based; a unified image/build strategy must account for both runtimes and native dependencies.

Required work before Discord can be toggled in the unified deployment:

1. Add an explicit managed-runtime mode that disables the Discord-owned HTTP listener when supervised by the unified service.
2. Keep the existing standalone Discord deployment mode working unchanged.
3. Add a child-process adapter with bounded graceful shutdown, forced-kill timeout, exit-code capture, and restart policy owned by the supervisor.
4. Migrate Discord persistence from SQLite to platform-scoped Neon tables with a verified data migration and rollback/export path. Do not point the existing SQLite implementation at an ephemeral filesystem and call it shared persistence.
5. Ensure the unified image contains compatible Node and Python runtimes plus ffmpeg/Deno/yt-dlp dependencies.
6. Verify Discord child health through an IPC/heartbeat or dedicated private endpoint that does not bind the public Render port.

### Shared service and deployment risks

A child-process boundary isolates many platform-specific failures, but it does not isolate a Render host failure, parent Node process crash, OOM kill, or shared resource exhaustion. The unified service must expose this tradeoff clearly.

Before cutover:

- Inspect the actual Yram Render service build/start configuration and resource limits.
- Build and test a combined image in CI before changing the live service.
- Keep the existing Messenger, Discord, and dashboard services available as rollback targets.
- Do not change production Render settings or run a production Neon migration as part of feature-branch work.
- Do not delete or disable existing services until the unified deployment has passed a controlled verification window.

## Recommended implementation order

1. Finish supervisor/store tests and review.
2. Extract Messenger runtime lifecycle from the monolithic entrypoint, preserving existing behavior.
3. Add managed-mode support to the Discord project and build a supervised child-process adapter.
4. Migrate Discord SQLite data to Neon with explicit platform scoping and a tested rollback.
5. Create and verify the combined Node/Python/ffmpeg/Deno build.
6. Add authenticated dashboard controls and per-platform status/health.
7. Run integration tests with both platforms OFF, each platform ON independently, both ON, and failure/restart scenarios.
8. Only after explicit approval, merge and perform a staged Yram deployment while preserving rollback services.

## Non-goals for this phase

- No production login/session changes.
- No Messenger command or name-resolution rewrite.
- No Discord.js rewrite.
- No production Neon migration.
- No Render service/environment changes.
- No merge or deployment authorization implied by this plan.

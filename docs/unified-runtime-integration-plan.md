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


### Messenger resource acquisition inventory (2026-12-04)

A targeted source pass over `index.js` and the scheduler modules identified the following acquisition sites. This is an ownership inventory, not evidence that Messenger can yet be stopped independently.

| Resource / acquisition | Current owner | Existing cleanup | Lifecycle classification |
|---|---|---|---|
| `watchdogTimer` from `startWatchdog()` | Process health watchdog | `stopWatchdog()` | Shared process resource; do not dispose for Messenger-only OFF until watchdog semantics are split into platform and host health |
| `appStatePersistenceTimer` (20-minute interval) | Messenger app-state persistence | Cleared only by `gracefulShutdown()` | Messenger-related, but requires a final checkpoint and an explicit restart-safe start/stop contract |
| Incoming-event dedup cleanup interval | Messenger event deduplication map | `messengerHousekeeping.stop()` | Now owned by a restartable helper; starts at the existing startup point and is stopped with process shutdown |
| Traffic cleanup/worker interval | Messenger traffic governor queue cleanup/worker | `messengerHousekeeping.stop()` | Now owned by the same restartable helper; the queue itself remains a separate live-work concern and must be drained/fenced for Messenger OFF |
| `heartbeatTimer` per dashboard SSE response | Dashboard SSE client | `dashboardEventClients.remove/closeAll` | Shared dashboard resource; must remain active when Messenger is OFF |
| `loginRetryTimer`, `proxyGateRetryTimer`, `mqttReconnectTimer`, MQTT activity watchdog | Messenger login/listener recovery | Existing targeted clear/stop helpers and `detachActiveMessengerListener()` | Messenger-owned; already partially detached, but retry callbacks and all generations still need one lifecycle owner |
| Bible scheduler interval | Bible feature | `stopBibleVerseScheduler()` | Messenger feature scheduler; start/stop functions are idempotent and restartable, but the startup tick is asynchronous |
| Cleanup scheduler interval + 30-second startup timeout | Maintenance scheduler | `stopCleanupScheduler()` now clears both handles | Messenger-associated maintenance; pending startup timeout cancellation and restart-after-stop are covered by a focused lifecycle test |
| Last Chamber session timers | Games feature | `shutdownGames()` exists | Messenger feature runtime; must prove that shutdown clears all session timers and can be safely reinitialized |
| Debate timers | Debate manager | `stopDebateRuntime()` | Messenger feature runtime; must inspect in-flight async callbacks and restart behavior |
| Jaiden countdown per-thread timers | Countdown feature | Per-state `clearTimer` and restore logic | Messenger feature runtime; requires a top-level stop-all operation and generation invalidation |
| Broadcast stagger timers | Messenger broadcast feature | `pendingBroadcastTimers` cleared by process shutdown | Messenger-owned; needs an OFF-path cancellation policy and send callback fencing |
| Per-request API timeout timers | Individual API lookup/request | Cleared when request settles (in most paths) | Ephemeral operation resources; generation fencing is more appropriate than central registration |
| Message-handler delayed reactions, typing, nickname and queue work | Messenger event handlers / feature modules | Mixed or local cancellation | Messenger-owned asynchronous work; inventory each module's cancel semantics before claiming a complete stop |

#### Integration order from this inventory

1. Move remaining module-evaluation Messenger timers (especially app-state persistence) behind explicit start functions. Incoming-event dedup and traffic housekeeping now use a restartable helper while preserving their startup behavior.
2. Add explicit stop-all/restart contracts to feature schedulers that currently expose only per-session cancellation or process-shutdown cleanup. In particular, retain and cancel the cleanup scheduler's startup timeout.
3. Add a Messenger generation token checked by every delayed callback, scheduler tick, login/reconnect callback, and queued send before it performs work. Increment the token before disposing resources so callbacks already in flight become inert.
4. Register each long-lived acquisition with `messengerResourceScope` immediately after creation; unregister it when the resource completes naturally or is replaced. Do not register dashboard SSE, Express, Neon, process signal handlers, or host watchdog resources in this scope.
5. Test stop while each asynchronous operation is pending, then restart and assert exactly one listener/scheduler per feature. A successful MQTT detach alone is not an acceptance test.

The inventory exposed a concrete cleanup gap: `stopCleanupScheduler()` previously left its initial 30-second startup timeout alive. The scheduler now retains and clears that timeout as well as its recurring interval. The Messenger login-success path now relies on the scheduler's own idempotency rather than a one-way startup flag, allowing a future stop/start cycle to recreate it. A focused test covers cancellation, duplicate starts, idempotent stops, and restart-after-stop. In-flight maintenance still needs an explicit cancellation/drain policy before the scheduler can be treated as a complete Messenger disposer.


### Cross-platform games strategy (2026-12-04)

The two existing game catalogs should be unified at the product/logic level, not by blindly importing one platform's command handlers into the other.

- Messenger `games.js` currently exposes daily/work, trivia, RPS, roll, guess, coin flip, blackjack, slots, math, riddle, 8-ball, game-center/rules/status, and Last Chamber. Its shutdown currently clears in-memory timers and sessions.
- Discord already has Python cogs for games and trivia, including RPS, roll, guess, coin flip, slots, blackjack, 8-ball, roulette, odd/even, war, baccarat, higher/lower, target, reaction, scramble, hangman, mastermind, mines, and gamehall. It also has existing game-stat, arcade tournament/season, and RPG-related SQLite tables.
- Do not replace Discord's existing games or silently remove Discord-only games. Build one ECLIPSE game catalogue with capability flags and platform adapters. Messenger-only and Discord-only features remain clearly marked until equivalent interactions are implemented.
- Reuse deterministic game rules, validation, scoring, and question/riddle content through a platform-neutral game-core contract. Keep Messenger and Discord command parsing, embeds/text, buttons/reactions, and interaction lifecycle in their respective adapters. Because the current implementations are JavaScript and Python, choose either a language-neutral rules/API contract with shared golden test vectors or a carefully versioned shared service; avoid an unreviewed full rewrite.
- Namespace every active session, player identity, leaderboard, and persisted result by platform (and by Discord guild where relevant). Never assume a Facebook thread ID and Discord guild/channel/user ID are interchangeable.
- Preserve Discord's existing SQLite data during the migration. Map and export it before any Neon cutover; do not point both platforms at unscoped game tables.
- Acceptance tests: same deterministic input yields equivalent rule outcomes on both adapters; platform-scoped sessions cannot collide; a platform OFF stops only that platform's game timers and interactions; shared catalogue accurately labels availability and parity.


### Messenger housekeeping lifecycle slice (2026-12-04)

The incoming-event dedup cleanup interval and traffic cleanup/worker interval are now owned by `messenger-housekeeping.js`. The helper has explicit idempotent `start()` / `stop()` operations, injectable interval functions, and status reporting. `index.js` starts it at the same startup phase as the former module-level intervals and stops it during process-wide shutdown. Focused tests cover duplicate starts, callback behavior, unref, idempotent stop, restart-after-stop, invalid dependencies, and rollback if the second interval cannot be created.

This is a bounded resource-ownership improvement, not a Messenger adapter. It does not stop the traffic send queue, app-state persistence, MQTT/login work, or feature-level asynchronous operations.

### Additional restart blockers found in feature managers (2026-12-04)

- The Jaiden target countdown manager exposes `stop()`, which invalidates active generations, clears per-thread timers, and clears in-memory states. It also sets an internal permanent `stopped` flag and exposes no resume/start method. Persisted state can be restored only by a fresh manager instance or after a deliberate restart contract is added and tested.
- The Jaiden message queue's `stop()` sets a permanent stopped flag. It clears queued jobs, but an in-flight send cannot be cancelled at the network layer. Its current queue map/drain completion behavior needs generation-safe restart handling before the same instance can be reused.
- The Debate manager's `stopDebateRuntime()` clears the stale-sweep interval and active round timers, while `initDebate(api)` recreates the sweep interval and reloads persisted state. The complete stop/re-init behavior for already loaded sessions and callbacks still needs regression coverage.
- The Bible verse scheduler is structurally restartable: its start guard is reset by `stopBibleVerseScheduler()`. Its immediate asynchronous startup tick is not currently cancelled/drained by stop.
- Last Chamber shutdown clears the shared game-session maps and timers; a safe restart still depends on proving the login-success restoration path rehydrates every persisted session exactly once.
- Delayed milestone reactions are scheduled with untracked `setTimeout` calls. Their callback has a generation predicate, but the timeout itself is not centrally cancellable; a Messenger lifecycle generation fence is still required.

These findings are blockers for a truthful independent Messenger OFF/ON control. Do not wire the supervisor to the current managers as though their stop methods were all restart-safe.


### Jaiden countdown and FIFO lifecycle slice (2026-12-04)

The Jaiden Target countdown manager now exposes an idempotent `start(api)` contract alongside `stop()`. Stop invalidates the manager generation, clears inactivity timers and cancellable inter-number waits, and clears in-memory states without deleting the persisted checkpoint. Start restores those checkpoints into the same manager instance. Asynchronous target lookup, persistence, restore, forced-start, and receipt operations are fenced against stop/restart generations so stale completions cannot recreate timers or continue a prior countdown.

The dedicated Jaiden FIFO now exposes idempotent `start()` / `stop()`. Stop invalidates active drain generations, cancels queue delay/retry waits, resolves queued work as stopped, and detaches old queue states. A network send already in flight cannot be recalled, but its old drain cannot consume newly enqueued work after restart. The Messenger login-success path starts both managers; process shutdown stops both.

Focused regressions cover same-instance countdown checkpoint restore, cancellation of pending countdown waits, idempotent lifecycle calls, queue restart, and the critical case where a send is still in flight while the queue is stopped and restarted.

These two Jaiden managers are now restart-capable in isolation, but they do not complete Messenger lifecycle extraction. The general Jaiden cooldown timers, broadcast stagger timers, app-state persistence, MQTT/login recovery, in-flight Messenger sends, and remaining game/debate/maintenance callbacks still need explicit ownership and generation policy. A Messenger-only OFF control remains blocked until those are integrated and tested together.


### Jaiden cooldown timer ownership (2026-12-04)

The delayed Jaiden reply cooldown timers have been extracted from `index.js` into `jaiden-cooldown-runtime.js`. The helper owns its timer map and exposes `start()`, `stop()`, `schedule()`, and thread-scoped `clear()`. Stop invalidates pending callbacks and clears every timeout; a restarted runtime accepts fresh work. Existing `extend`, `ignore`, and dedicated FIFO `queue` modes retain their behavior. Messenger login success starts this runtime, and process shutdown stops it.

Focused tests cover timer extension/latest-job behavior, ignore semantics, stop/restart generation fencing, thread-scoped clearing, and idempotent lifecycle calls. This removes another module-level delayed-work owner from the Messenger lifecycle inventory. The general Banat burst queues and their per-thread timers remain separate and still require their own stop/drain contract.


### Shared game catalogue foundation (2026-12-04)

A versioned, language-neutral catalogue now lives at `shared/game-catalog.json`, with JavaScript validation/query helpers in `shared/game-catalog.js`.

- The catalogue identifies eight initial shared games: trivia, RPS, roll, guess, coin flip, blackjack, slots, and 8-ball.
- Messenger-only entries retain the current Messenger experiences (riddle, math, exam, daily/work rewards, Last Chamber, Social Chaos).
- Discord-only entries preserve the audited Discord collection (roulette, odd/even, war, baccarat, higher/lower, target, reaction, scramble, hangman, mastermind, mines, arcade, tournaments, RPG).
- Each entry has a stable ID, display name, category, parity classification, and explicit platform list. The validator rejects duplicate IDs, unsupported platforms, malformed entries, and parity/platform mismatches.
- The catalogue is descriptive metadata only. It does not register commands, change runtime availability, move game logic, or migrate player data.

Focused Node tests cover the schema, shared-game set, platform-only visibility, duplicate detection, parity consistency, and invalid platform requests. The same JSON contract is intended to be consumed by the Python Discord adapter; a corresponding Discord-side reader and test suite still need to be added. The linked GitHub integration currently denied branch creation in `discord-music-bot`, so no Discord repository files were changed.

Next game integration slice: define and test platform-neutral deterministic rules with shared golden vectors for the first common game (RPS), then adapt the existing Messenger and Discord handlers without changing their command UX or economy semantics. Do not expose a dashboard toggle until each adapter actually implements the game and lifecycle contract.


### First shared game-core slice: Rock Paper Scissors (2026-12-04)

The first deterministic shared-rule slice is now defined for RPS:

- `shared/game-rules/rps-v1.json` is the language-neutral contract and golden-vector set (all nine choice combinations).
- `shared/game-rules/rps.js` is a pure JavaScript implementation with strict choice validation and no Messenger/network/database dependencies.
- `test/shared-rps-rules.test.js` checks every golden vector, normalization, and invalid-input rejection.

This deliberately does not replace the existing Messenger or Discord command handlers, alter either platform's economy/reward rules, or change game sessions. The next adapter step is to consume the same golden-vector JSON from the Discord Python repository and prove equivalent outcomes there before switching either command handler to the shared rule.


### RPS parity implementation and Messenger adapter (2026-12-04)

The first shared rule is now exercised from both Node and Python against the same `shared/game-rules/rps-v1.json` golden vectors:

- JavaScript core: `shared/game-rules/rps.js`.
- Python reference implementation: `shared/game-rules/python/eclipse_rps.py`.
- Python unittest suite: `test/python/test_rps.py`.
- A dedicated GitHub Actions workflow runs the JavaScript, Python, catalogue, and Messenger adapter tests on relevant pushes and pull requests.

The Messenger game handler now calls `shared/game-rules/messenger-rps-adapter.js`. The adapter translates the canonical shared-core result `tie` into Messenger's existing `draw` label, preserving the existing three-round match flow, streak handling, XP/coin accounting, text presentation, and command interface. Focused tests cover this compatibility mapping and win/loss outcomes.

Discord's existing RPS command was audited: it uses a player-owned button view, chooses a random bot move, and returns `win` / `loss` / `tie` while retaining its own bet and server-coin handling. The Python reference rules match its round resolution, but they have **not** been wired into `discord-music-bot` because the GitHub integration denied branch creation there. No Discord handler, economy, or runtime file was changed. The next safe step is to obtain write access to a feature branch in that repository, vendor the small Python rules module there, and add parity tests before changing the existing Discord handler.


## Implementation update — 2026-12-04

This section supersedes the earlier Discord-boundary assumptions above.

### Repository and data-source correction

The selected repository, akobudoy20011-dev/mess-bot, does not contain the previously described Discord main.py, database.py, Dockerfile, or SQLite database. The user has confirmed there is no separate Discord bot repository to integrate. The earlier statements describing an existing external Discord Python project and its SQLite data are therefore not a verified source of code or data. Do not attempt a SQLite migration or claim existing Discord-only game implementations are present.

### In-repository Discord runtime added

The new Discord runtime lives in discord_runtime/ in this repository:

- main.py is a discord.py slash-command process. It does not bind the public Render port.
- discordRuntimeAdapter.js launches it as a child process, waits for a readiness IPC event, tracks heartbeats, and performs bounded SIGTERM/SIGKILL shutdown.
- platformRuntimeControl.js restores the saved Discord enabled state, exposes status/control helpers, and applies up to three health-recovery attempts in a 15-minute window with backoff.
- bootstrap.js initializes runtime control without allowing a Discord startup failure to block legacy Messenger startup.
- index.js exposes authenticated GET and POST dashboard endpoints at /api/dashboard/platform-runtime and /api/dashboard/platform-runtime/:platform.
- discord_runtime/store.py uses the existing DATABASE_URL/Neon database and creates the additive eclipse_discord_game_profiles table. Discord IDs are scoped by guild or DM scope and do not collide with Messenger thread/user IDs.
- Dockerfile.unified provides a combined Node 22 + Python 3.11 container definition. It is an artifact for CI/review only; no Render service has been switched to it.

### Current Discord game coverage

The first Discord slash-command slice provides /games, /game, and /balance, with command paths for the eight catalogue games currently marked shared: RPS, dice roll, coin flip, number guess, trivia, blackjack, slots, and Magic 8-Ball. The Discord RPS command uses the same Python golden-vector rules as the Messenger adapter.

This is command availability, not full mechanic parity. The first pass does not yet reproduce Messenger's complete best-of-three/streak/reward/wager/animation/session mechanics; blackjack and guess are currently one-round interactions; trivia uses a small Discord-local question set; slots has no wager. Messenger-only games and the descriptive Discord-only catalogue entries are not yet ported/verified. Do not describe every game as feature-identical or production-complete.

Discord profiles currently use a Discord-only Neon table with a starter balance and XP/game/win counters. A shared cross-platform wallet or identity linking is not enabled; this avoids silently merging unrelated Messenger and Discord accounts.

### Controls and safety boundary

- Discord ON/OFF is available through the authenticated backend dashboard API and persists desired state in Neon.
- Discord child shutdown is included in the parent process shutdown path.
- Discord health recovery is bounded; after three failed attempts in 15 minutes it stops retrying and requires review.
- Messenger is deliberately reported as LEGACY_MANAGED with can_toggle: false. Its full set of timers, listeners, callbacks, and background jobs is not yet registered with the Messenger resource scope, so a Messenger-only OFF action is still unsafe and is not exposed by the new endpoint.
- The dashboard controls are staged in PR #211 of the Render-connected akobudoy20011-dev/messenger-bot-admin repository. The Yram Render workspace's dashboard service is wired to that repository; the separate Yram mirror PR was closed as superseded.
- No Discord token has been configured or used in this branch. Live Discord gateway connection and command registration are unverified.
- The combined Docker image now builds successfully in GitHub Actions after setting YOUTUBE_DL_SKIP_DOWNLOAD and installing yt-dlp into the Python virtual environment. This verifies the Dockerfile build path, not a live Render cutover.
- No production Neon migration was manually run, no Render configuration was changed, and no services were merged, deleted, or deployed.

### Remaining work before unified production cutover

1. Keep the combined image build and complete backend CI green on the final PR head; the latest code checks and image build have passed.
2. Merge and verify dashboard PR #211 in the repository connected to the Yram Render dashboard service, then exercise authenticated API requests.
3. Expand Discord game handlers to the full intended Messenger feature set, using platform-neutral rule modules and isolated Discord sessions; do not mark catalogue parity until each game's behavior is covered.
4. Complete Messenger resource ownership extraction and start/stop/restart tests before exposing Messenger OFF.
5. Verify the selected Render service's build/runtime configuration, Python executable path, memory limits, and container support without changing production.
6. Run controlled staging checks with Discord disabled, Discord enabled, Discord crash/recovery, Messenger unaffected by Discord OFF, and both platforms running.
7. Obtain explicit approval before changing Render configuration, applying production schema changes, merging, or deploying.


### Render workspace audit — read-only

The Yram Render workspace currently has the existing mess-bot web service linked to akobudoy20011-dev/mess-bot on main. It is configured as a native Node service with build command npm install and start command npm start, on the Free plan in Singapore. The existing messenger-bot-admin service is linked to akobudoy20011-dev/messenger-bot-admin. No separate Discord service is present in the workspace.

This confirms the deployable dashboard PR must target the akobudoy20011-dev dashboard repository (PR #211), not the Yram mirror. It also means Dockerfile.unified is not active on the current bot service: the existing Node service will not automatically run the Python child until its Render runtime/build configuration is deliberately changed to use the unified Dockerfile. That change is intentionally deferred until approval and staging validation. The workspace, services, environment variables, and deployments were not modified during this audit.

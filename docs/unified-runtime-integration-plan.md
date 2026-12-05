# Unified ECLIPSE Runtime — Current Integration Status

**Status date:** 2026-12-05  
**Backend PR:** [#322](https://github.com/akobudoy20011-dev/mess-bot/pull/322)  
**Dashboard PR:** [#211](https://github.com/akobudoy20011-dev/messenger-bot-admin/pull/211)

This document is the authoritative current status. Older planning notes from 2026-12-04 are superseded by this implementation update.

## Target architecture

- Keep the Messenger backend and Discord runtime in the existing `akobudoy20011-dev/mess-bot` repository. There is no separate Discord bot repository.
- Run one Node host process for the dashboard/API and supervise Messenger plus a Python `discord.py` child process independently.
- Messenger OFF must stop only Messenger-owned work. Discord OFF must stop only the Discord child. The dashboard and shared Neon connection remain available.
- Reuse the existing Neon `DATABASE_URL`. Discord identities and wallets are scoped separately from Messenger; no silent account or balance merging.
- Keep existing Render services available as rollback targets until the unified service has passed staging.

## Backend implementation

### Runtime supervision

- `platformRuntimeSupervisor.js` serializes start/stop transitions per platform, persists desired state, retains failed handles for cleanup, and reports runtime health.
- `platformRuntimeControl.js` registers both platform adapters, restores desired state, supervises Discord child health, and bounds automatic Discord recovery to three attempts per 15-minute window.
- `messengerResourceScope.js` owns reverse-order cleanup callbacks for Messenger resources.
- Messenger's adapter currently registers cleanup for the watchdog, housekeeping, Jaiden countdown and queue, Jaiden cooldown, Bible scheduler, Debate runtime, Messenger game sessions, pending broadcasts, music queues, MQTT listener/recovery, and traffic governor.
- Messenger login is started from the supervised lifecycle rather than directly at module load. Late login/retry callbacks are fenced by the paused state and listener generation.
- If the platform-control store cannot initialize, the entrypoint has a legacy-safe Messenger startup fallback rather than failing the whole bot during module import.
- Host shutdown uses serialized supervisor stops and preserves the saved desired ON/OFF state for the next boot. It does not call Facebook logout.

**Important:** this is an integrated lifecycle slice, not proof of production readiness. The module still has host-level resources (for example, dashboard/SSE, process signal handlers, Neon, and app-state persistence) that must remain outside a Messenger-only stop. CI and staging must verify that no Messenger callback can recreate work after OFF and that start/stop/restart does not duplicate listeners or feature timers.

### Discord runtime

- `discordRuntimeAdapter.js` launches `discord_runtime/main.py` as a child process.
- The child emits readiness and heartbeat IPC events; the adapter waits for readiness, redacts the token from logs, checks heartbeat freshness, sends SIGTERM, and uses bounded SIGKILL fallback.
- Managed mode has no public HTTP listener, so it does not compete with the Node dashboard's Render port.
- The child reads `DISCORD_BOT_TOKEN` from the environment. The token must be configured securely in Render; it must never be committed or pasted into chat.
- Discord persistence uses the existing Neon database and additive, platform-scoped tables. Pending wagers are refunded during process recovery.

## Game coverage

All 16 entries currently marked shared in `shared/game-catalog.json` have Discord command equivalents:

1. Rock Paper Scissors
2. Dice Roll
3. Coin Flip
4. Number Guess
5. Trivia
6. Blackjack
7. Slots
8. Magic 8-Ball
9. Riddle
10. Math Challenge
11. Exam Challenge
12. Daily Reward
13. Work Reward
14. Last Chamber
15. Social Chaos
16. ECLIPSE RPG (full Messenger RPG router)

The RPG entry is exposed through Discord `/rpg command:<mode> [target]`. It forwards commands to the existing Messenger RPG router inside the Node host, preserving the same RPG mechanics instead of maintaining a divergent Python rewrite. Discord IDs are namespaced (`discord:<user-id>`) and each guild has its own RPG scope (`discord:guild:<guild-id>`); DM play uses a separate DM scope. The optional target maps to the existing mention/reply target used by guild invites, ambushes, and owner tools. Parent/child IPC is bidirectional and does not use a Messenger login or session. The Messenger character-roleplay handler and private Last Star quest handler are also invoked in the same order as the Messenger router; private quest access still requires an exact configured player/admin identity.

The router includes character/class progression, skills, spells, affinities, special moves, combat, inventory/equipment, exploration, quests, dungeons, map/world state, seasons/weather, property/buildings, kingdoms/diplomacy, armies/regiments/formations, marches, scouting, raids/ambushes, guilds, companions, crafting, loot, world bosses/events, siege campaigns, and RPG special-access controls. The Discord command is an adapter for the existing text-command interface; it does not claim that Discord has a separately redesigned native UI for every RPG subsystem.

Discord uses native slash commands, buttons, and modals rather than importing Messenger-specific message handlers. The RPS rule implementation is checked against shared language-neutral golden vectors. The Discord trivia, riddle, and exam banks are bundled in `discord_runtime/data/`; the riddle and exam source sets were checked against the Messenger banks, and the bundled counts are 1,450 trivia questions, 772 riddles, and 200 exam questions.

Command availability is not the same as identical presentation or proven full mechanic parity. Messenger animations/message edits are translated into Discord interactions. The final gameplay acceptance pass must cover wagers, payouts/tax, XP, streaks, cooldowns, timeouts, retries, and concurrent interaction behavior before claiming complete rule parity.

## Dashboard implementation

Dashboard PR #211 adds **Operations → System → Platform runtimes** with:

- Independent Messenger ON/OFF and Discord ON/OFF controls.
- Per-platform state, desired state, health, and error display.
- Confirmation that names the selected platform and states the other platform remains untouched.
- A refresh action and a note that Discord requires the securely configured backend token.

The backend API contract is:

- `GET /api/dashboard/platform-runtime`
- `POST /api/dashboard/platform-runtime/:platform` with `{ "enabled": boolean }`, where platform is `messenger` or `discord`.

The dashboard UI is in the existing dashboard repository because that is the repository connected to the Yram Render dashboard service. This does not create a separate Discord bot repository.

## Build and CI

- `Dockerfile.unified` provides Node 22 + Python 3.11 and installs the Discord runtime dependencies plus the existing media dependencies.
- GitHub Actions validates backend syntax/repository tests, ws3-fca compatibility, shared RPS rules, Discord command/runtime tests, Python compilation, and the combined Docker build.
- A green CI result proves only the checked code paths and build. It does not prove live Facebook session health, Discord gateway connection, Render resource sizing, or staging behavior.

## Render and production boundary

The existing Yram bot service is currently a native Node service. It will not run the Python child merely because `Dockerfile.unified` exists; the service must deliberately be switched to the unified Dockerfile/container configuration.

No Render service, environment variable, production Neon migration, merge, or deployment has been changed as part of this branch work. The existing services must remain available for rollback.

Before cutover:

1. Review the final backend and dashboard PRs and obtain explicit approval to merge.
2. Securely add `DISCORD_BOT_TOKEN` to the target Yram Render service; do not put the secret in source control or chat.
3. Configure the existing bot service to build from `Dockerfile.unified` only after approval.
4. Confirm the existing `DATABASE_URL` is present and accessible; allow the additive Discord schema to initialize through the runtime.
5. Stage with Discord OFF, Discord ON, Discord crash/recovery, Messenger OFF while Discord stays online, Discord OFF while Messenger stays online, and both platforms ON.
6. Verify Facebook session persistence and listener recovery across host restarts.
7. Keep the current production services and previous service configuration available until the controlled verification window passes.

## Remaining acceptance checks

- Fresh final-head CI must pass for all backend workflows, including the Discord runtime and combined Docker build.
- The platform-control test must prove both directions of isolation: Messenger OFF leaves Discord running, and Discord OFF leaves Messenger running.
- Verify host shutdown stops both runtime adapters without changing their saved desired states.
- Run a staging test with a real Discord token and the target Render environment.
- Verify the dashboard's authenticated GET/POST contract against the deployed backend before exposing controls to normal use.
- Do not call the unified project production-ready until these checks pass.

## Rollback

If staging fails, restore the existing Render service to its prior native Node build/start configuration and keep the existing Messenger/dashboard services online. Leave the Discord runtime disabled. Do not delete the existing services or manually reverse additive Neon tables as part of an emergency rollback; investigate data and service state first.

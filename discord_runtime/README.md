# ECLIPSE Discord runtime

The Discord bot lives inside the existing mess-bot repository. It is not a separate repository or Render service.

## Runtime contract

- The Node ECLIPSE host supervises Discord as an independent child process.
- Discord credentials are read only from DISCORD_BOT_TOKEN; never commit, log, or display the token.
- The Discord child does not bind the public Render PORT; the parent dashboard owns that port.
- Readiness and health heartbeats are sent to the parent over stdout IPC.
- SIGTERM triggers bounded graceful shutdown; the parent may force-stop the child if needed.
- Discord game profiles, question cycles, exam progress, wagers, and Last Chamber tables are namespaced separately from Messenger data in the existing Neon database.
- On Discord process startup, pending reserved wagers are refunded so a restart cannot strand coins in an unfinished interactive game.
- A missing token leaves Discord stopped and must not prevent legacy Messenger startup.

## Discord commands currently implemented

- /games action:menu|rules|status, /balance, /rpg command:<mode> [target] (full Messenger RPG command router); the game status includes wallet, XP, wins, streaks, and active game/RPG session.
- /game rps: Messenger shared RPS rules, best-of-three, streak multiplier.
- /game roll: SAFE / BALANCED / RISKY tiers, custom die sides, cash-out / 50-50 ladder.
- /game coinflip: heads/tails wager and cash-out / 50-50 ladder.
- /game guess: configurable range, three attempts, 4x / 2.5x / 1.5x wager multipliers, optional double-down.
- /game trivia: full 1,450-question Messenger bank with per-server non-repeat cycles.
- /game blackjack: hit, stand, double-down, push refunds, ace handling, and 3:2 natural payout.
- /game slots: Messenger 3×3 weighted reels and five paylines.
- /game math, /game riddle: interactive answer modals; full 772-riddle bank with non-repeat cycles.
- /game 8ball: full Messenger response set.
- /game exam and /exam: 20 questions, subject tracks, 15-minute timer, 70% pass mark, 200-question bank, player progress and anti-repeat history.
- /daily, /work: Messenger cooldowns, streak/work rewards, and 50/50 reward gamble.
- /social: the 13 Social Chaos profile/pair games plus a rules mode; single-target and two-player modes are all exposed.
- /chamber: multiplayer Last Chamber, standard and jackpot lobbies, wager-weighted elimination, timed cash-out windows, and persisted recovery.
- /rpg: executes the existing Messenger RPG router through a bidirectional host IPC bridge; command syntax and game rules remain owned by the Messenger RPG modules.
- /ai: privately starts/continues the existing Messenger AI companion session. Replies to the slash interaction are ephemeral; after an authorized user starts a session, ordinary messages in that same Discord channel are handled by the existing AI conversation/memory pipeline. Sessions and memories are scoped by Discord channel and namespaced user ID. Owner authorization follows the existing ECLIPSE owner registry; configure the Discord snowflake in `ADMIN_IDS` or the existing AI primary-user setting.
- /banat: permission-gated, cancellable channel queues using the existing Messenger text pools: Normal Spam supports up to 100 lines, Dogmode up to 200 with the invoking display name suffix, and Custom Text is sent exactly as entered once without a suffix. Queues send at a 2.5-second interval and expose start/stop/status actions.
- /jaiden: permission-gated target set/add/remove/list, per-channel enable/disable/status, force-start/stop, and personality-line actions. Each Discord channel has its own persisted roster and selected target; after a completed 100-count run the runtime rotates to the least-recently-targeted roster member. Target activity starts/resets the existing five-minute inactivity timer; the countdown sends 1–100 at the existing two-second cadence, cancels if the target returns, persists progress for restart recovery, and posts the completion receipt.
- Jaiden personality replies use the shared 100-line pools, per-channel non-repeat history, and configured extend/queue/ignore cooldown behavior. Queued replies persist in PostgreSQL; pending items resume after restart. An in-flight send interrupted by process death is marked unknown and is not replayed, avoiding duplicate Discord messages.
- Incoming Discord messages use the existing explicit Banat trigger pools. When a channel's Jaiden Target is enabled, messages from the selected member use the existing Messenger Jaiden reply pool and a persisted per-channel FIFO with the configured typing/interval settings; the 50% random reply mode is also preserved. Ordinary non-target conversation is not automatically roasted.
- /automod: per-server on/off/status control for native Discord message-flood protection; enabled servers automatically timeout members who send 9 messages within 8 seconds.
- /moderate: native Discord warn, timeout, kick, and ban actions with action-specific permission and role-hierarchy checks.
- /warnings: view the latest 10 persisted warnings for a member; /unban: unban by Discord user ID.
- Discord message-content intent is enabled in code. It must also be enabled in the Discord Developer Portal. Messenger moderation handlers are not reused for Discord actions; Discord actions use Discord's own permission model and audit log.
- RPG coverage includes profile/start, classes and skills, magic/spells/affinities, special moves, inventory/equipment, map/world/regions/locations, seasons/weather, property/buildings/defense, kingdoms/pledges/diplomacy, army/training/formations/regiments, marches/travel, combat/hunt/attack/defend/skills/items/casting, exploration, quests, dungeons, rest, scouting, raids/ambushes, guilds/armory/relics/raids, companions/pets, crafting/forge/loot, world bosses/events, siege campaigns, and special-access/GM tools.
- The optional `target` user argument supplies the Messenger router's mention/reply target for commands that invite, ambush, or administer another player.
- Character roleplay prefixes (for example `!dorian hello`) can be entered in the same command field; their conversations and the identity-locked Last Star quest return privately as ephemeral Discord replies.

## RPG routing and identity isolation

- Discord `/rpg command:<mode>` forwards the requested command to the existing Node Messenger RPG router; it does not maintain a second set of RPG rules.
- RPG state is keyed by `discord:guild:<guild-id>` (or a separate DM scope) and `discord:<user-id>`, preventing collisions with Messenger thread/user identities while sharing the same RPG feature implementation.
- The Node host returns RPG messages over the child's stdin IPC channel. The child has no direct Messenger session and does not send through Facebook.
- Configure a Discord owner's raw snowflake in the existing `ADMIN_IDS` setting to preserve owner-only RPG GM actions on Discord. Do not grant server-wide administrator permissions implicitly.
- The private Last Star quest remains identity-locked. To allow its existing player on Discord, add that Discord snowflake to the comma-separated `SPECIAL_PLAYER_ID` setting alongside any existing Messenger ID; the feature remains unavailable to everyone else.

## Economy and persistence

- Discord wallet profiles are scoped by guild (or DM scope), distinct from Messenger thread/user IDs. No silent identity or wallet linking occurs.
- A reserved wager is deducted atomically and tracked by an idempotent ledger row. It is either settled once or refunded once.
- Gambling wins reset the three-loss protection streak. Losses update the streak and apply the same capped protection rule.
- Trivia and riddle question cycles and exam question history persist in Neon, independently per Discord player/server scope.
- Last Chamber sessions are channel-scoped while player wallets remain guild-scoped.

## Environment

Required:
- DISCORD_BOT_TOKEN
- DATABASE_URL

Optional:
- DISCORD_GUILD_ID for fast guild-scoped command registration during staging. Omit for global registration.

Never paste bot tokens into chat or commit them. Configure them through the Render environment UI.

## Current boundary

Messenger still boots through its legacy entrypoint. Messenger's complete resource lifecycle has not yet been extracted and verified, so the new backend intentionally reports it as LEGACY_MANAGED and does not expose an independent OFF action. Discord can be independently started/stopped without invoking Messenger logout or disconnect.

The combined Dockerfile is a build artifact for CI/review. The existing Render service has not been switched from its native Node runtime, no production migration has been manually run, and no service has been merged or deployed.


## Durable Banat queues

Normal Spam, Dogmode, and Custom Text queues are stored in PostgreSQL. Active queues resume after a Discord child restart. Delivery is at-least-once: if the process exits after Discord accepts a message but before the database checkpoint commits, the most recent message can be repeated. A failed send marks the queue failed for operator review rather than looping indefinitely.

## Join RaidGuard

Join-burst protection is opt-in and requires the Discord Server Members privileged intent. First enable **Server Members Intent** in the Discord Developer Portal for the application. Then set `DISCORD_MEMBER_INTENT_ENABLED=true` in the Render environment and restart the Discord runtime. Only after that, use `/raidguard action:on` in a server (Manage Server permission). A burst of at least 10 joins within 30 seconds times out new arrivals for 10 minutes and posts alerts in the channel where RaidGuard was enabled. Use `/raidguard action:off` to disable it. The privileged intent remains disabled by default so existing deployments do not unexpectedly request it.

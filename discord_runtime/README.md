# ECLIPSE Discord runtime

This runtime is being added inside the existing `mess-bot` repository. It is not a separate repository or Render service.

## Runtime contract

- The Node ECLIPSE host supervises Discord as an independent child process.
- Discord credentials are read only from `DISCORD_BOT_TOKEN`; never commit or print the token.
- The Discord child must not bind the public Render `PORT`. The parent dashboard owns that port.
- Health is reported to the parent over stdout IPC; the child must stop cleanly on SIGTERM.
- Discord game sessions and player records must be platform/guild/channel scoped in the existing Neon database. Do not reuse Messenger thread IDs or mutate Messenger tables.
- A missing token leaves Discord stopped and must not prevent Messenger startup.
- No production service, database migration, or deployment is performed by this feature branch.

## Delivery status

The repository currently contains the shared runtime supervisor and the Messenger game implementation. The Discord adapter, Discord interaction handlers, and platform-scoped game persistence are still being implemented and must pass CI before this runtime is enabled in Render.

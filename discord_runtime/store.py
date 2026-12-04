"""Discord-only game profiles stored in the shared Neon database."""
from __future__ import annotations
import asyncpg

class DiscordGameStore:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self.pool = pool

    async def record_game(self, scope_id: str, user_id: str, won: bool = False) -> None:
        await self.pool.execute(
            """
            INSERT INTO eclipse_discord_game_profiles
              (guild_or_scope_id, discord_user_id, balance, xp, games_played, wins, updated_at)
            VALUES ($1, $2, 100, 5, 1, $3, NOW())
            ON CONFLICT (guild_or_scope_id, discord_user_id) DO UPDATE SET
              xp = eclipse_discord_game_profiles.xp + 5,
              games_played = eclipse_discord_game_profiles.games_played + 1,
              wins = eclipse_discord_game_profiles.wins + EXCLUDED.wins,
              updated_at = NOW()
            """,
            str(scope_id), str(user_id), 1 if won else 0,
        )

    async def get_profile(self, scope_id: str, user_id: str) -> dict:
        row = await self.pool.fetchrow(
            """
            SELECT balance, xp, games_played, wins
            FROM eclipse_discord_game_profiles
            WHERE guild_or_scope_id = $1 AND discord_user_id = $2
            """,
            str(scope_id), str(user_id),
        )
        if row is None:
            return {"balance": 100, "xp": 0, "games_played": 0, "wins": 0}
        return dict(row)

    async def close(self) -> None:
        await self.pool.close()


async def create_store(database_url: str) -> DiscordGameStore:
    if not database_url or not database_url.strip():
        raise RuntimeError("DATABASE_URL is required for Discord game persistence.")
    pool = await asyncpg.create_pool(
        dsn=database_url.strip(),
        min_size=1,
        max_size=3,
        command_timeout=10,
        ssl="require",
    )
    try:
        await pool.execute(
            """
            CREATE TABLE IF NOT EXISTS eclipse_discord_game_profiles (
              guild_or_scope_id TEXT NOT NULL,
              discord_user_id TEXT NOT NULL,
              balance BIGINT NOT NULL DEFAULT 100,
              xp BIGINT NOT NULL DEFAULT 0,
              games_played BIGINT NOT NULL DEFAULT 0,
              wins BIGINT NOT NULL DEFAULT 0,
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              PRIMARY KEY (guild_or_scope_id, discord_user_id)
            )
            """
        )
    except Exception:
        await pool.close()
        raise
    return DiscordGameStore(pool)

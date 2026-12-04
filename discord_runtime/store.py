"""Discord-only ECLIPSE economy and game persistence in shared Neon."""
from __future__ import annotations

import asyncpg
import secrets
import hashlib
import random
import time

STARTING_BALANCE = 100
WIN_TAX_RATE = 0.10
MAX_WIN_TAX = 1_000_000
DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000
WORK_COOLDOWN_MS = 60 * 60 * 1000


class DiscordGameStore:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self.pool = pool

    async def _ensure_profile(self, conn: asyncpg.Connection, scope_id: str, user_id: str) -> None:
        await conn.execute(
            """
            INSERT INTO eclipse_discord_game_profiles
              (guild_or_scope_id, discord_user_id, balance, xp, games_played, wins, updated_at)
            VALUES ($1, $2, $3, 0, 0, 0, NOW())
            ON CONFLICT (guild_or_scope_id, discord_user_id) DO NOTHING
            """,
            str(scope_id), str(user_id), STARTING_BALANCE,
        )

    async def get_profile(self, scope_id: str, user_id: str) -> dict:
        async with self.pool.acquire() as conn:
            await self._ensure_profile(conn, scope_id, user_id)
            row = await conn.fetchrow(
                """
                SELECT balance, xp, games_played, wins, daily_streak,
                       last_daily, last_work, rps_streak
                FROM eclipse_discord_game_profiles
                WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                """,
                str(scope_id), str(user_id),
            )
        return dict(row)

    async def settle_game(
        self, scope_id: str, user_id: str, *, wager: int = 0,
        gross_payout: int = 0, xp_delta: int = 0, won: bool = False,
    ) -> dict:
        """Atomically charge a wager, tax a winning payout, update XP and stats."""
        for name, value in (("wager", wager), ("gross_payout", gross_payout), ("xp_delta", xp_delta)):
            if isinstance(value, bool) or not isinstance(value, int):
                raise ValueError(f"{name} must be an integer")
        if wager < 0 or gross_payout < 0 or wager > 10_000_000 or gross_payout > 2_000_000_000:
            raise ValueError("wager or payout is outside the allowed range")
        tax = min(int(gross_payout * WIN_TAX_RATE), MAX_WIN_TAX)
        net_payout = max(0, gross_payout - tax)
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await self._ensure_profile(conn, scope_id, user_id)
                row = await conn.fetchrow(
                    """
                    SELECT balance, xp, loss_streak
                    FROM eclipse_discord_game_profiles
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    FOR UPDATE
                    """,
                    str(scope_id), str(user_id),
                )
                balance = int(row["balance"])
                if balance < wager:
                    raise ValueError("Not enough wallet coins.")
                next_balance = balance - wager + net_payout
                loss_streak = int(row["loss_streak"])
                protection = 0
                if wager > 0 and won:
                    loss_streak = 0
                elif wager > 0 and not won:
                    loss_streak += 1
                    if loss_streak >= 3:
                        protection = min(int(balance * 0.10), 500_000)
                        next_balance += protection
                        loss_streak = 0
                next_xp = max(0, int(row["xp"]) + xp_delta)
                await conn.execute(
                    """
                    UPDATE eclipse_discord_game_profiles
                    SET balance = $3, xp = $4,
                        games_played = games_played + 1,
                        wins = wins + $5,
                        loss_streak = $6,
                        updated_at = NOW()
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    """,
                    str(scope_id), str(user_id), next_balance, next_xp,
                    1 if won else 0, loss_streak,
                )
        return {
            "balance": next_balance, "xp": next_xp, "gross_payout": gross_payout,
            "tax": tax, "net_payout": net_payout, "protection": protection,
            "wager": wager, "won": bool(won),
        }

    async def claim_daily(self, scope_id: str, user_id: str, now_ms: int) -> dict:
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await self._ensure_profile(conn, scope_id, user_id)
                row = await conn.fetchrow(
                    """
                    SELECT balance, xp, last_daily, daily_streak
                    FROM eclipse_discord_game_profiles
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    FOR UPDATE
                    """,
                    str(scope_id), str(user_id),
                )
                last = int(row["last_daily"] or 0)
                elapsed = int(now_ms) - last
                if elapsed < DAILY_COOLDOWN_MS:
                    return {"claimed": False, "remaining_ms": DAILY_COOLDOWN_MS - elapsed}
                current_streak = int(row["daily_streak"] or 0)
                streak = current_streak + 1 if elapsed <= 48 * 60 * 60 * 1000 else 1
                base = 200
                bonus = min(streak * 25, 500)
                reward = base + bonus
                balance = int(row["balance"]) + reward
                xp = int(row["xp"]) + 50
                await conn.execute(
                    """
                    UPDATE eclipse_discord_game_profiles
                    SET balance = $3, xp = $4, last_daily = $5,
                        daily_streak = $6, updated_at = NOW()
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    """,
                    str(scope_id), str(user_id), balance, xp, int(now_ms), streak,
                )
        return {"claimed": True, "base": base, "bonus": bonus, "reward": reward,
                "streak": streak, "balance": balance, "xp": xp}

    async def claim_work(
        self, scope_id: str, user_id: str, now_ms: int, job: str, earned: int, xp_reward: int,
    ) -> dict:
        if not 1 <= int(earned) <= 100_000 or not 1 <= int(xp_reward) <= 1000:
            raise ValueError("work reward is outside the allowed range")
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await self._ensure_profile(conn, scope_id, user_id)
                row = await conn.fetchrow(
                    """
                    SELECT balance, xp, last_work
                    FROM eclipse_discord_game_profiles
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    FOR UPDATE
                    """,
                    str(scope_id), str(user_id),
                )
                elapsed = int(now_ms) - int(row["last_work"] or 0)
                if elapsed < WORK_COOLDOWN_MS:
                    return {"claimed": False, "remaining_ms": WORK_COOLDOWN_MS - elapsed}
                balance = int(row["balance"]) + int(earned)
                xp = int(row["xp"]) + int(xp_reward)
                await conn.execute(
                    """
                    UPDATE eclipse_discord_game_profiles
                    SET balance = $3, xp = $4, last_work = $5, updated_at = NOW()
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    """,
                    str(scope_id), str(user_id), balance, xp, int(now_ms),
                )
        return {"claimed": True, "job": str(job), "earned": int(earned),
                "xp_reward": int(xp_reward), "balance": balance, "xp": xp}

    async def resolve_claim_gamble(
        self, scope_id: str, user_id: str, amount: int, won: bool,
    ) -> dict:
        if isinstance(amount, bool) or not isinstance(amount, int) or amount <= 0 or amount > 100_000_000:
            raise ValueError("invalid gamble amount")
        gross = amount * 2 if won else 0
        tax = min(int(gross * WIN_TAX_RATE), MAX_WIN_TAX)
        net = gross - tax
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await self._ensure_profile(conn, scope_id, user_id)
                row = await conn.fetchrow(
                    """
                    SELECT balance, xp, loss_streak FROM eclipse_discord_game_profiles
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2 FOR UPDATE
                    """,
                    str(scope_id), str(user_id),
                )
                balance = int(row["balance"])
                if balance < amount:
                    raise ValueError("Not enough wallet coins to risk the full amount.")
                balance -= amount
                loss_streak = int(row["loss_streak"])
                protection = 0
                if won:
                    balance += net
                    loss_streak = 0
                else:
                    loss_streak += 1
                    if loss_streak >= 3:
                        protection = min(int((balance + amount) * 0.10), 500_000)
                        balance += protection
                        loss_streak = 0
                await conn.execute(
                    """
                    UPDATE eclipse_discord_game_profiles
                    SET balance = $3, loss_streak = $4, updated_at = NOW()
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    """,
                    str(scope_id), str(user_id), balance, loss_streak,
                )
        return {"won": bool(won), "gross_payout": gross, "tax": tax,
                "net_payout": net, "protection": protection, "balance": balance,
                "xp": int(row["xp"])}


    async def record_gambling_win(self, scope_id: str, user_id: str) -> None:
        async with self.pool.acquire() as conn:
            await self._ensure_profile(conn, scope_id, user_id)
            await conn.execute(
                """
                UPDATE eclipse_discord_game_profiles
                SET loss_streak = 0, updated_at = NOW()
                WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                """, str(scope_id), str(user_id),
            )

    async def update_rps_streak(self, scope_id: str, user_id: str, won: bool) -> int:
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await self._ensure_profile(conn, scope_id, user_id)
                row = await conn.fetchrow(
                    """
                    SELECT rps_streak FROM eclipse_discord_game_profiles
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2 FOR UPDATE
                    """,
                    str(scope_id), str(user_id),
                )
                streak = int(row["rps_streak"]) + 1 if won else 0
                await conn.execute(
                    """
                    UPDATE eclipse_discord_game_profiles SET rps_streak = $3, updated_at = NOW()
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    """,
                    str(scope_id), str(user_id), streak,
                )
        return streak




    async def select_exam_questions(self, scope_id: str, user_id: str, questions: tuple,
                                    mode: str = "mixed", total: int = 20) -> list:
        tracks = {
            "math": {"Mathematics"}, "english": {"English"},
            "physics": {"Physics"}, "chemistry": {"Chemistry"},
            "biology": {"Biology"}, "geography": {"Geography"},
            "logic": {"Logic"}, "science": {"Physics", "Chemistry", "Biology"},
            "mixed": None,
        }
        if mode not in tracks:
            raise ValueError("Unknown exam track.")
        subject_set = tracks[mode]
        pool = [q for q in questions if subject_set is None or q[4] in subject_set]
        if len(pool) < total:
            raise ValueError("Not enough questions are available for this exam track.")
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute(
                    """
                    INSERT INTO eclipse_discord_exam_profiles
                      (scope_id, discord_user_id, recent_ids, updated_at)
                    VALUES ($1, $2, ARRAY[]::text[], NOW())
                    ON CONFLICT (scope_id, discord_user_id) DO NOTHING
                    """, str(scope_id), str(user_id),
                )
                row = await conn.fetchrow(
                    """
                    SELECT recent_ids FROM eclipse_discord_exam_profiles
                    WHERE scope_id = $1 AND discord_user_id = $2 FOR UPDATE
                    """, str(scope_id), str(user_id),
                )
                recent = set(row["recent_ids"] or [])
                unseen = [q for q in pool if q[0] not in recent]
                if len(unseen) < total:
                    unseen = pool[:]
                random.SystemRandom().shuffle(unseen)
                selected = unseen[:total]
                updated_recent = ((list(row["recent_ids"] or []) + [q[0] for q in selected])[-80:])
                await conn.execute(
                    """
                    UPDATE eclipse_discord_exam_profiles
                    SET recent_ids = $3::text[], updated_at = NOW()
                    WHERE scope_id = $1 AND discord_user_id = $2
                    """, str(scope_id), str(user_id), updated_recent,
                )
        return selected

    async def record_exam_result(
        self, scope_id: str, user_id: str, *, score: int, total: int,
        answered: int, passed: bool,
    ) -> dict:
        percent = round((int(score) / max(1, int(total))) * 100)
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute(
                    """
                    INSERT INTO eclipse_discord_exam_profiles
                      (scope_id, discord_user_id, recent_ids, updated_at)
                    VALUES ($1, $2, ARRAY[]::text[], NOW())
                    ON CONFLICT (scope_id, discord_user_id) DO NOTHING
                    """, str(scope_id), str(user_id),
                )
                row = await conn.fetchrow(
                    """
                    UPDATE eclipse_discord_exam_profiles
                    SET exams = exams + 1,
                        passed = passed + $3,
                        best_score = GREATEST(best_score, $4),
                        best_percent = GREATEST(best_percent, $5),
                        questions_answered = questions_answered + $6,
                        correct_answers = correct_answers + $4,
                        last_exam_at = $7,
                        updated_at = NOW()
                    WHERE scope_id = $1 AND discord_user_id = $2
                    RETURNING exams, passed, best_score, best_percent,
                              questions_answered, correct_answers
                    """, str(scope_id), str(user_id), 1 if passed else 0,
                    int(score), percent, int(answered), int(time.time() * 1000),
                )
        return dict(row)

    async def next_question(self, game: str, scope_id: str, questions: tuple) -> tuple:
        if not questions:
            raise ValueError(f"No {game} questions are available.")
        ids = [
            hashlib.sha256(str(question[0]).strip().lower().encode("utf-8")).hexdigest()
            for question in questions
        ]
        by_id = dict(zip(ids, questions))
        initial_pool = ids[:]
        random.SystemRandom().shuffle(initial_pool)
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute(
                    """
                    INSERT INTO eclipse_discord_question_cycles
                      (scope_id, game_id, pool, used, recent, current_idx, updated_at)
                    VALUES ($1, $2, $3::text[], ARRAY[]::text[], ARRAY[]::text[], 0, NOW())
                    ON CONFLICT (scope_id, game_id) DO NOTHING
                    """, str(scope_id), str(game), initial_pool,
                )
                row = await conn.fetchrow(
                    """
                    SELECT pool, used, recent, current_idx
                    FROM eclipse_discord_question_cycles
                    WHERE scope_id = $1 AND game_id = $2 FOR UPDATE
                    """, str(scope_id), str(game),
                )
                pool = [item for item in row["pool"] if item in by_id]
                used = set(item for item in row["used"] if item in by_id)
                recent = [item for item in row["recent"] if item in by_id][-50:]
                index = int(row["current_idx"] or 0)
                if len(used) >= len(ids) or index >= len(pool) or not pool:
                    pool = ids[:]
                    random.SystemRandom().shuffle(pool)
                    used = set()
                    index = 0
                recent_set = set(recent)
                selected = None
                while index < len(pool):
                    candidate = pool[index]
                    index += 1
                    if candidate not in used and candidate not in recent_set:
                        selected = candidate
                        break
                if selected is None:
                    index = 0
                    while index < len(pool):
                        candidate = pool[index]
                        index += 1
                        if candidate not in used:
                            selected = candidate
                            break
                if selected is None:
                    raise RuntimeError(f"Could not select an unused {game} question.")
                used.add(selected)
                recent = (recent + [selected])[-50:]
                await conn.execute(
                    """
                    UPDATE eclipse_discord_question_cycles
                    SET pool = $3::text[], used = $4::text[], recent = $5::text[],
                        current_idx = $6, updated_at = NOW()
                    WHERE scope_id = $1 AND game_id = $2
                    """, str(scope_id), str(game), pool, list(used), recent, index,
                )
        return by_id[selected]

    async def reserve_wager(self, scope_id: str, user_id: str, amount: int, game: str) -> str:
        if isinstance(amount, bool) or not isinstance(amount, int) or not 1 <= amount <= 10_000_000:
            raise ValueError("wager must be between 1 and 10,000,000")
        wager_id = secrets.token_hex(16)
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await self._ensure_profile(conn, scope_id, user_id)
                row = await conn.fetchrow(
                    "SELECT balance FROM eclipse_discord_game_profiles WHERE guild_or_scope_id = $1 AND discord_user_id = $2 FOR UPDATE",
                    str(scope_id), str(user_id),
                )
                if int(row["balance"]) < amount:
                    raise ValueError("Not enough wallet coins.")
                await conn.execute(
                    "UPDATE eclipse_discord_game_profiles SET balance = balance - $3, updated_at = NOW() WHERE guild_or_scope_id = $1 AND discord_user_id = $2",
                    str(scope_id), str(user_id), amount,
                )
                await conn.execute(
                    """
                    INSERT INTO eclipse_discord_game_wagers
                      (wager_id, guild_or_scope_id, discord_user_id, amount, game, state, created_at)
                    VALUES ($1, $2, $3, $4, $5, 'pending', NOW())
                    """, wager_id, str(scope_id), str(user_id), amount, str(game)[:40],
                )
        return wager_id

    async def settle_reserved_wager(
        self, wager_id: str, *, gross_payout: int = 0, xp_delta: int = 0, won: bool = False,
        refund: bool = False,
    ) -> dict:
        if any(isinstance(v, bool) or not isinstance(v, int) for v in (gross_payout, xp_delta)):
            raise ValueError("payout and XP must be integers")
        if gross_payout < 0 or gross_payout > 2_000_000_000:
            raise ValueError("payout is outside the allowed range")
        tax = min(gross_payout // 10, MAX_WIN_TAX)
        net = gross_payout - tax
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                wager = await conn.fetchrow(
                    "SELECT * FROM eclipse_discord_game_wagers WHERE wager_id = $1 FOR UPDATE",
                    str(wager_id),
                )
                if not wager or wager["state"] != "pending":
                    raise ValueError("wager is not pending or was already settled")
                scope_id, user_id = wager["guild_or_scope_id"], wager["discord_user_id"]
                profile = await conn.fetchrow(
                    "SELECT balance, xp, loss_streak FROM eclipse_discord_game_profiles WHERE guild_or_scope_id = $1 AND discord_user_id = $2 FOR UPDATE",
                    scope_id, user_id,
                )
                balance = int(profile["balance"]) + net
                loss_streak = int(profile["loss_streak"])
                protection = 0
                if refund:
                    balance += int(wager["amount"])
                elif won:
                    loss_streak = 0
                else:
                    loss_streak += 1
                    if loss_streak >= 3:
                        protection = min(int((balance + int(wager["amount"])) * 0.10), 500_000)
                        balance += protection
                        loss_streak = 0
                xp = max(0, int(profile["xp"]) + xp_delta)
                await conn.execute(
                    """
                    UPDATE eclipse_discord_game_profiles
                    SET balance = $3, xp = $4, games_played = games_played + 1,
                        wins = wins + $5, loss_streak = $6, updated_at = NOW()
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    """, scope_id, user_id, balance, xp, 1 if won else 0, loss_streak,
                )
                await conn.execute(
                    "UPDATE eclipse_discord_game_wagers SET state = 'settled', settled_at = NOW() WHERE wager_id = $1",
                    str(wager_id),
                )
        return {"balance": balance, "xp": xp, "gross_payout": gross_payout,
                "tax": tax, "net_payout": net, "protection": protection,
                "wager": int(wager["amount"]), "won": bool(won)}

    async def increase_reserved_wager(self, wager_id: str, amount: int) -> int:
        if isinstance(amount, bool) or not isinstance(amount, int) or amount <= 0 or amount > 10_000_000:
            raise ValueError("additional wager must be between 1 and 10,000,000")
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                wager = await conn.fetchrow(
                    "SELECT * FROM eclipse_discord_game_wagers WHERE wager_id = $1 FOR UPDATE",
                    str(wager_id),
                )
                if not wager or wager["state"] != "pending":
                    raise ValueError("wager is not pending")
                profile = await conn.fetchrow(
                    "SELECT balance FROM eclipse_discord_game_profiles WHERE guild_or_scope_id = $1 AND discord_user_id = $2 FOR UPDATE",
                    wager["guild_or_scope_id"], wager["discord_user_id"],
                )
                if int(profile["balance"]) < amount:
                    raise ValueError("Not enough wallet coins to double the wager.")
                await conn.execute(
                    "UPDATE eclipse_discord_game_profiles SET balance = balance - $3, updated_at = NOW() WHERE guild_or_scope_id = $1 AND discord_user_id = $2",
                    wager["guild_or_scope_id"], wager["discord_user_id"], amount,
                )
                total = int(wager["amount"]) + amount
                await conn.execute(
                    "UPDATE eclipse_discord_game_wagers SET amount = $2 WHERE wager_id = $1",
                    str(wager_id), total,
                )
        return total


    async def forfeit_reserved_wager(self, wager_id: str) -> dict:
        """Close a won game's pending ladder without recording a second gambling loss."""
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                wager = await conn.fetchrow(
                    "SELECT * FROM eclipse_discord_game_wagers WHERE wager_id = $1 FOR UPDATE",
                    str(wager_id),
                )
                if not wager or wager["state"] != "pending":
                    raise ValueError("wager is not pending or was already settled")
                profile = await conn.fetchrow(
                    "SELECT balance, xp FROM eclipse_discord_game_profiles WHERE guild_or_scope_id = $1 AND discord_user_id = $2 FOR UPDATE",
                    wager["guild_or_scope_id"], wager["discord_user_id"],
                )
                await conn.execute(
                    """
                    UPDATE eclipse_discord_game_profiles
                    SET games_played = games_played + 1, wins = wins + 1, updated_at = NOW()
                    WHERE guild_or_scope_id = $1 AND discord_user_id = $2
                    """, wager["guild_or_scope_id"], wager["discord_user_id"],
                )
                await conn.execute(
                    "UPDATE eclipse_discord_game_wagers SET state = 'settled', settled_at = NOW() WHERE wager_id = $1",
                    str(wager_id),
                )
        return {"balance": int(profile["balance"]), "xp": int(profile["xp"]),
                "wager": int(wager["amount"]), "won": True}

    async def refund_reserved_wager(self, wager_id: str, reason: str = "cancelled") -> bool:
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                wager = await conn.fetchrow(
                    "SELECT * FROM eclipse_discord_game_wagers WHERE wager_id = $1 FOR UPDATE",
                    str(wager_id),
                )
                if not wager or wager["state"] != "pending":
                    return False
                await conn.execute(
                    "UPDATE eclipse_discord_game_profiles SET balance = balance + $3, updated_at = NOW() WHERE guild_or_scope_id = $1 AND discord_user_id = $2",
                    wager["guild_or_scope_id"], wager["discord_user_id"], int(wager["amount"]),
                )
                await conn.execute(
                    "UPDATE eclipse_discord_game_wagers SET state = 'refunded', settled_at = NOW(), game = game || ':' || $2 WHERE wager_id = $1",
                    str(wager_id), str(reason)[:30],
                )
        return True

    async def recover_open_wagers(self) -> int:
        """Refund wagers left pending by a process/host restart."""
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                rows = await conn.fetch(
                    "SELECT wager_id, guild_or_scope_id, discord_user_id, amount FROM eclipse_discord_game_wagers WHERE state = 'pending' FOR UPDATE"
                )
                for row in rows:
                    await conn.execute(
                        "UPDATE eclipse_discord_game_profiles SET balance = balance + $3, updated_at = NOW() WHERE guild_or_scope_id = $1 AND discord_user_id = $2",
                        row["guild_or_scope_id"], row["discord_user_id"], int(row["amount"]),
                    )
                    await conn.execute(
                        "UPDATE eclipse_discord_game_wagers SET state = 'refunded', settled_at = NOW() WHERE wager_id = $1",
                        row["wager_id"],
                    )
        return len(rows)

    async def record_game(self, scope_id: str, user_id: str, won: bool = False) -> None:
        await self.settle_game(
            scope_id, user_id, xp_delta=5, won=won,
        )

    async def close(self) -> None:
        await self.pool.close()


async def create_store(database_url: str) -> DiscordGameStore:
    if not database_url or not database_url.strip():
        raise RuntimeError("DATABASE_URL is required for Discord game persistence.")
    pool = await asyncpg.create_pool(
        dsn=database_url.strip(), min_size=1, max_size=3,
        command_timeout=10, ssl="require",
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
              daily_streak INTEGER NOT NULL DEFAULT 0,
              last_daily BIGINT,
              last_work BIGINT,
              rps_streak INTEGER NOT NULL DEFAULT 0,
              loss_streak INTEGER NOT NULL DEFAULT 0,
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              PRIMARY KEY (guild_or_scope_id, discord_user_id)
            )
            """
        )
        await pool.execute(
            """
            CREATE TABLE IF NOT EXISTS eclipse_discord_exam_profiles (
              scope_id TEXT NOT NULL,
              discord_user_id TEXT NOT NULL,
              recent_ids TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
              exams BIGINT NOT NULL DEFAULT 0,
              passed BIGINT NOT NULL DEFAULT 0,
              best_score INTEGER NOT NULL DEFAULT 0,
              best_percent INTEGER NOT NULL DEFAULT 0,
              questions_answered BIGINT NOT NULL DEFAULT 0,
              correct_answers BIGINT NOT NULL DEFAULT 0,
              last_exam_at BIGINT NOT NULL DEFAULT 0,
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              PRIMARY KEY (scope_id, discord_user_id)
            )
            """
        )
        await pool.execute(
            """
            CREATE TABLE IF NOT EXISTS eclipse_discord_question_cycles (
              scope_id TEXT NOT NULL,
              game_id TEXT NOT NULL,
              pool TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
              used TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
              recent TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
              current_idx INTEGER NOT NULL DEFAULT 0,
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              PRIMARY KEY (scope_id, game_id)
            )
            """
        )
        await pool.execute(
            """
            CREATE TABLE IF NOT EXISTS eclipse_discord_game_wagers (
              wager_id TEXT PRIMARY KEY,
              guild_or_scope_id TEXT NOT NULL,
              discord_user_id TEXT NOT NULL,
              amount BIGINT NOT NULL CHECK (amount > 0),
              game TEXT NOT NULL,
              state TEXT NOT NULL CHECK (state IN ('pending', 'settled', 'refunded')),
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              settled_at TIMESTAMPTZ
            )
            """
        )
        await pool.execute(
            """
            CREATE INDEX IF NOT EXISTS eclipse_discord_game_wagers_pending_idx
            ON eclipse_discord_game_wagers (state, created_at)
            WHERE state = 'pending'
            """
        )
        await pool.execute(
            """
            ALTER TABLE eclipse_discord_game_profiles
              ADD COLUMN IF NOT EXISTS daily_streak INTEGER NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS last_daily BIGINT,
              ADD COLUMN IF NOT EXISTS last_work BIGINT,
              ADD COLUMN IF NOT EXISTS rps_streak INTEGER NOT NULL DEFAULT 0,
              ADD COLUMN IF NOT EXISTS loss_streak INTEGER NOT NULL DEFAULT 0
            """
        )
    except Exception:
        await pool.close()
        raise
    return DiscordGameStore(pool)

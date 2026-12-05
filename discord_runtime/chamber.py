"""Persistent Discord Last Chamber game, isolated from Messenger tables."""
from __future__ import annotations

import asyncio
import secrets
import random
import time
from typing import Any

MIN_PLAYERS = 2
MAX_PLAYERS = 8
MIN_BET = 100_000
MAX_BET = 2_000_000
JACKPOT_MIN_PLAYERS = 4
JACKPOT_MIN_BET = 500_000
LOBBY_TIMEOUT = 10 * 60
DECISION_SECONDS = 25
REVEAL_MIN_SECONDS = 1.8
REVEAL_JITTER_SECONDS = 0.9
RETRY_SECONDS = 15
MAX_ROUND_RETRIES = 5
CASHOUT_PCT = (0.25, 0.40, 0.60, 0.80)


def elimination_weights(wagers: list[int]) -> list[int]:
    if len(wagers) < 2 or any(isinstance(w, bool) or not isinstance(w, int) or w <= 0 for w in wagers):
        raise ValueError("at least two positive integer wagers are required")
    total = sum(wagers)
    return [total - wager for wager in wagers]


def cashout_offer(pot: int, wager: int, alive_wagers: list[int], round_number: int) -> int:
    if pot < 0 or wager <= 0 or not alive_wagers or wager not in alive_wagers:
        raise ValueError("invalid chamber cash-out inputs")
    total = sum(alive_wagers)
    pct = CASHOUT_PCT[min(max(round_number, 1), len(CASHOUT_PCT)) - 1]
    return max(1, int(pot * wager / total * pct))


class DiscordChamberManager:
    def __init__(self, bot: Any, pool: Any, logger: Any = None):
        self.bot = bot
        self.pool = pool
        self.logger = logger
        self.sessions: dict[str, dict] = {}
        self.locks: dict[str, asyncio.Lock] = {}
        self.tasks: dict[str, set[asyncio.Task]] = {}

    async def initialize(self) -> None:
        await self.pool.execute(
            """
            CREATE TABLE IF NOT EXISTS eclipse_discord_chamber_sessions (
              id BIGSERIAL PRIMARY KEY,
              scope_id TEXT NOT NULL,
              wallet_scope_id TEXT NOT NULL,
              channel_id TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'lobby'
                CHECK (status IN ('lobby', 'active', 'ended', 'cancelled')),
              mode TEXT NOT NULL DEFAULT 'standard'
                CHECK (mode IN ('standard', 'jackpot')),
              host_id TEXT NOT NULL,
              pot BIGINT NOT NULL DEFAULT 0,
              max_players INTEGER NOT NULL DEFAULT 8,
              current_round INTEGER NOT NULL DEFAULT 0,
              created_at BIGINT NOT NULL,
              started_at BIGINT,
              ended_at BIGINT,
              winner_id TEXT
            )
            """
        )
        await self.pool.execute(
            """
            ALTER TABLE eclipse_discord_chamber_sessions
              ADD COLUMN IF NOT EXISTS wallet_scope_id TEXT
            """
        )
        await self.pool.execute(
            """
            UPDATE eclipse_discord_chamber_sessions
            SET wallet_scope_id = scope_id WHERE wallet_scope_id IS NULL
            """
        )
        await self.pool.execute(
            """
            ALTER TABLE eclipse_discord_chamber_sessions
              ALTER COLUMN wallet_scope_id SET NOT NULL
            """
        )
        await self.pool.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS eclipse_discord_chamber_one_open
            ON eclipse_discord_chamber_sessions(scope_id)
            WHERE status IN ('lobby', 'active')
            """
        )
        await self.pool.execute(
            """
            CREATE TABLE IF NOT EXISTS eclipse_discord_chamber_players (
              session_id BIGINT NOT NULL
                REFERENCES eclipse_discord_chamber_sessions(id) ON DELETE CASCADE,
              scope_id TEXT NOT NULL,
              discord_user_id TEXT NOT NULL,
              display_name TEXT,
              wager BIGINT NOT NULL,
              status TEXT NOT NULL DEFAULT 'alive',
              turn_order INTEGER,
              payout BIGINT NOT NULL DEFAULT 0,
              survived_rounds INTEGER NOT NULL DEFAULT 0,
              joined_at BIGINT NOT NULL,
              eliminated_at BIGINT,
              PRIMARY KEY (session_id, discord_user_id)
            )
            """
        )
        await self.pool.execute(
            """
            CREATE TABLE IF NOT EXISTS eclipse_discord_chamber_rounds (
              id BIGSERIAL PRIMARY KEY,
              session_id BIGINT NOT NULL
                REFERENCES eclipse_discord_chamber_sessions(id) ON DELETE CASCADE,
              round_number INTEGER NOT NULL,
              discord_user_id TEXT NOT NULL,
              outcome TEXT NOT NULL,
              created_at BIGINT NOT NULL
            )
            """
        )
        await self.pool.execute(
            """
            CREATE INDEX IF NOT EXISTS eclipse_discord_chamber_rounds_session_idx
            ON eclipse_discord_chamber_rounds(session_id, round_number)
            """
        )
        await self._restore_open_sessions()

    def _lock(self, scope_id: str) -> asyncio.Lock:
        if scope_id not in self.locks:
            self.locks[scope_id] = asyncio.Lock()
        return self.locks[scope_id]

    def _spawn(self, scope_id: str, coroutine) -> None:
        task = asyncio.create_task(coroutine)
        self.tasks.setdefault(scope_id, set()).add(task)
        task.add_done_callback(lambda done: self.tasks.get(scope_id, set()).discard(done))

    async def _channel(self, channel_id: str):
        channel = self.bot.get_channel(int(channel_id))
        if channel is None:
            try:
                channel = await self.bot.fetch_channel(int(channel_id))
            except Exception:
                return None
        return channel

    async def _send(self, scope_id: str, content: str) -> None:
        session = self.sessions.get(scope_id)
        if not session:
            return
        channel = await self._channel(session["channel_id"])
        if channel is None:
            if self.logger:
                self.logger.warning("[DISCORD CHAMBER] channel unavailable for scope %s", scope_id)
            return
        try:
            await channel.send(content[:1900])
        except Exception as error:
            if self.logger:
                self.logger.warning("[DISCORD CHAMBER] send failed: %s", type(error).__name__)

    async def _restore_open_sessions(self) -> None:
        async with self.pool.acquire() as conn:
            sessions = await conn.fetch(
                """
                SELECT * FROM eclipse_discord_chamber_sessions
                WHERE status IN ('lobby', 'active') ORDER BY id
                """
            )
            for row in sessions:
                players = await conn.fetch(
                    """
                    SELECT * FROM eclipse_discord_chamber_players
                    WHERE session_id = $1 ORDER BY turn_order NULLS LAST, joined_at, discord_user_id
                    """, row["id"],
                )
                scope = str(row["scope_id"])
                session = self._row_to_session(row, players)
                self.sessions[scope] = session
                if session["status"] == "lobby":
                    remaining = max(0, LOBBY_TIMEOUT - (int(time.time()) - session["created_at"] // 1000))
                    self._spawn(scope, self._lobby_expiry(scope, remaining))
                else:
                    self._spawn(scope, self._resume(scope))

    def _row_to_session(self, row, players) -> dict:
        return {
            "id": int(row["id"]), "scope_id": str(row["scope_id"]),
            "wallet_scope_id": str(row["wallet_scope_id"]),
            "channel_id": str(row["channel_id"]), "status": str(row["status"]),
            "mode": str(row["mode"]), "host_id": str(row["host_id"]),
            "pot": int(row["pot"]), "max_players": int(row["max_players"]),
            "round": int(row["current_round"]), "created_at": int(row["created_at"]),
            "players": {
                str(p["discord_user_id"]): {
                    "user_id": str(p["discord_user_id"]),
                    "name": str(p["display_name"] or "Player"),
                    "wager": int(p["wager"]), "status": str(p["status"]),
                    "turn_order": p["turn_order"], "payout": int(p["payout"]),
                    "survived_rounds": int(p["survived_rounds"]), "ready": False,
                } for p in players
            },
            "order": [str(p["discord_user_id"]) for p in players if p["turn_order"] is not None],
            "phase": "lobby" if row["status"] == "lobby" else "resolving",
            "decision_ends_at": 0, "retry_count": 0, "finish_retry_count": 0,
        }


    async def load_session(self, scope_id: str) -> dict | None:
        existing = self.sessions.get(scope_id)
        if existing:
            return existing
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT * FROM eclipse_discord_chamber_sessions WHERE scope_id = $1 AND status IN ('lobby', 'active') ORDER BY id DESC LIMIT 1",
                str(scope_id),
            )
            if not row:
                return None
            players = await conn.fetch(
                "SELECT * FROM eclipse_discord_chamber_players WHERE session_id = $1 ORDER BY turn_order NULLS LAST, joined_at, discord_user_id",
                row["id"],
            )
        session = self._row_to_session(row, players)
        self.sessions[scope_id] = session
        return session

    def _limits(self, mode: str) -> tuple[int, int]:
        return (JACKPOT_MIN_PLAYERS, JACKPOT_MIN_BET) if mode == "jackpot" else (MIN_PLAYERS, MIN_BET)

    def _alive(self, session: dict) -> list[dict]:
        ordered = session["order"] or list(session["players"])
        return [session["players"][user_id] for user_id in ordered
                if user_id in session["players"] and session["players"][user_id]["status"] == "alive"]

    def _odds(self, session: dict, player: dict) -> int:
        pool = list(session["players"].values()) if session["status"] == "lobby" else self._alive(session)
        total = sum(p["wager"] for p in pool)
        return round(player["wager"] / total * 100) if total else 0

    def _cashout_offer(self, session: dict, player: dict) -> int:
        alive = self._alive(session)
        return cashout_offer(session["pot"], player["wager"], [p["wager"] for p in alive], session["round"])

    def status_text(self, session: dict) -> str:
        heading = "🌑 LAST CHAMBER" + (" · JACKPOT" if session["mode"] == "jackpot" else "")
        if session["status"] == "lobby":
            lines = [heading, "A game of chance. One survivor takes the pot.",
                     f"Players: {len(session['players'])}/{session['max_players']}",
                     f"Pot: 🪙 {session['pot']:,}", ""]
            for player in session["players"].values():
                lines.append(f"◆ {player['name'][:18]} · {player['wager']:,} ({self._odds(session, player)}%)")
            min_players, min_bet = self._limits(session["mode"])
            lines += ["", f"Minimum bet: {min_bet:,}", f"Maximum bet: {MAX_BET:,}",
                      f"Needs {min_players}+ players.", "Use /chamber join to enter, /chamber start to seal."]
            return "\n".join(lines)
        lines = [heading, f"Round {max(1, session['round'])} · Pot 🪙 {session['pot']:,}", ""]
        for player in session["players"].values():
            state = player["status"].upper()
            suffix = f" · {player['payout']:,}" if player["status"] == "cashed_out" else ""
            lines.append(f"◆ {player['name'][:18]} · {state}{suffix}")
        if session["phase"] == "decision":
            seconds = max(0, session["decision_ends_at"] - int(time.time()))
            lines += ["", f"Decision window: {seconds}s", "Use /chamber cashout or /chamber continue."]
        return "\n".join(lines)

    async def create(self, scope_id: str, wallet_scope_id: str, channel_id: str,
                     user_id: str, mode: str = "standard") -> dict:
        async with self._lock(scope_id):
            if await self.load_session(scope_id):
                raise ValueError("A chamber is already open in this channel.")
            async with self.pool.acquire() as conn:
                row = await conn.fetchrow(
                    """
                    INSERT INTO eclipse_discord_chamber_sessions
                      (scope_id, wallet_scope_id, channel_id, status, mode, host_id, pot, max_players, current_round, created_at)
                    VALUES ($1, $2, $3, 'lobby', $4, $5, 0, $6, 0, $7)
                    RETURNING *
                    """, scope_id, wallet_scope_id, str(channel_id), mode, str(user_id),
                    MAX_PLAYERS, int(time.time() * 1000),
                )
            session = self._row_to_session(row, [])
            self.sessions[scope_id] = session
            self._spawn(scope_id, self._lobby_expiry(scope_id, LOBBY_TIMEOUT))
            return session

    async def join(self, scope_id: str, wallet_scope_id: str, channel_id: str, user_id: str, name: str,
                   wager: int, mode: str | None = None) -> dict:
        if isinstance(wager, bool) or not isinstance(wager, int) or wager > MAX_BET:
            raise ValueError(f"Wager must be between {MIN_BET:,} and {MAX_BET:,}.")
        async with self._lock(scope_id):
            session = self.sessions.get(scope_id)
            if session is None:
                session = await self.load_session(scope_id)
            if session is None:
                session_mode = mode or "standard"
                _min_players, min_bet = self._limits(session_mode)
                if wager < min_bet:
                    raise ValueError(f"Minimum wager for {session_mode} is {min_bet:,}.")
                async with self.pool.acquire() as conn:
                    async with conn.transaction():
                        row = await conn.fetchrow(
                            """
                            INSERT INTO eclipse_discord_chamber_sessions
                              (scope_id, wallet_scope_id, channel_id, status, mode, host_id, pot, max_players, current_round, created_at)
                            VALUES ($1, $2, $3, 'lobby', $4, $5, 0, $6, 0, $7)
                            RETURNING *
                            """, scope_id, wallet_scope_id, str(channel_id), session_mode, str(user_id), MAX_PLAYERS, int(time.time() * 1000),
                        )
                        session = self._row_to_session(row, [])
                        self.sessions[scope_id] = session
                self._spawn(scope_id, self._lobby_expiry(scope_id, LOBBY_TIMEOUT))
            if session["status"] != "lobby":
                raise ValueError("The chamber is already sealed.")
            if mode is not None and mode != session["mode"]:
                raise ValueError("This lobby uses a different mode.")
            _min_players, min_bet = self._limits(session["mode"])
            if wager < min_bet:
                raise ValueError(f"Minimum wager is {min_bet:,}.")
            if user_id in session["players"]:
                raise ValueError("You are already inside. Wagers are sealed once placed.")
            if len(session["players"]) >= session["max_players"]:
                raise ValueError("The chamber is full.")
            async with self.pool.acquire() as conn:
                async with conn.transaction():
                    db_session = await conn.fetchrow(
                        "SELECT status, pot FROM eclipse_discord_chamber_sessions WHERE id = $1 FOR UPDATE",
                        session["id"],
                    )
                    if not db_session or db_session["status"] != "lobby":
                        raise ValueError("The lobby has already closed.")
                    existing_player = await conn.fetchrow(
                        "SELECT display_name, wager, status, turn_order, payout, survived_rounds FROM eclipse_discord_chamber_players WHERE session_id = $1 AND discord_user_id = $2 FOR UPDATE",
                        session["id"], str(user_id),
                    )
                    if existing_player:
                        session["pot"] = int(db_session["pot"])
                        session["players"][str(user_id)] = {
                            "user_id": str(user_id), "name": str(existing_player["display_name"] or name)[:40],
                            "wager": int(existing_player["wager"]), "status": str(existing_player["status"]),
                            "turn_order": existing_player["turn_order"], "payout": int(existing_player["payout"]),
                            "survived_rounds": int(existing_player["survived_rounds"]), "ready": False,
                        }
                        return session
                    await conn.execute(
                        """
                        INSERT INTO eclipse_discord_game_profiles
                          (guild_or_scope_id, discord_user_id, balance, updated_at)
                        VALUES ($1, $2, 100, NOW())
                        ON CONFLICT (guild_or_scope_id, discord_user_id) DO NOTHING
                        """, session["wallet_scope_id"], str(user_id),
                    )
                    profile = await conn.fetchrow(
                        "SELECT balance FROM eclipse_discord_game_profiles WHERE guild_or_scope_id = $1 AND discord_user_id = $2 FOR UPDATE",
                        session["wallet_scope_id"], str(user_id),
                    )
                    if int(profile["balance"]) < wager:
                        raise ValueError("Not enough wallet coins.")
                    await conn.execute(
                        "UPDATE eclipse_discord_game_profiles SET balance = balance - $3, updated_at = NOW() WHERE guild_or_scope_id = $1 AND discord_user_id = $2",
                        session["wallet_scope_id"], str(user_id), wager,
                    )
                    await conn.execute(
                        """
                        INSERT INTO eclipse_discord_chamber_players
                          (session_id, scope_id, discord_user_id, display_name, wager, status, joined_at)
                        VALUES ($1, $2, $3, $4, $5, 'alive', $6)
                        """, session["id"], scope_id, str(user_id), name[:40], wager, int(time.time() * 1000),
                    )
                    await conn.execute(
                        "UPDATE eclipse_discord_chamber_sessions SET pot = pot + $2 WHERE id = $1",
                        session["id"], wager,
                    )
                    session["pot"] = int(db_session["pot"]) + wager
                    session["players"][str(user_id)] = {
                        "user_id": str(user_id), "name": name[:40], "wager": wager,
                        "status": "alive", "turn_order": None, "payout": 0,
                        "survived_rounds": 0, "ready": False,
                    }
            return session

    async def leave(self, scope_id: str, user_id: str) -> dict:
        async with self._lock(scope_id):
            session = self.sessions.get(scope_id)
            if not session or session["status"] != "lobby":
                raise ValueError("You cannot leave this chamber.")
            async with self.pool.acquire() as conn:
                async with conn.transaction():
                    row = await conn.fetchrow(
                        "SELECT status, pot, host_id FROM eclipse_discord_chamber_sessions WHERE id = $1 FOR UPDATE",
                        session["id"],
                    )
                    if not row:
                        raise ValueError("The chamber no longer exists.")
                    if row["status"] == "cancelled":
                        session["status"] = "cancelled"
                        self.sessions.pop(scope_id, None)
                        return session
                    if row["status"] != "lobby":
                        raise ValueError("The chamber has already started.")
                    removed = await conn.fetchrow(
                        """
                        DELETE FROM eclipse_discord_chamber_players
                        WHERE session_id = $1 AND discord_user_id = $2
                        RETURNING wager
                        """, session["id"], str(user_id),
                    )
                    pot = int(row["pot"])
                    host_id = str(row["host_id"])
                    if removed:
                        amount = int(removed["wager"])
                        await conn.execute(
                            "UPDATE eclipse_discord_game_profiles SET balance = balance + $3 WHERE guild_or_scope_id = $1 AND discord_user_id = $2",
                            session["wallet_scope_id"], str(user_id), amount,
                        )
                        pot = max(0, pot - amount)
                    remaining = await conn.fetch(
                        """
                        SELECT discord_user_id, display_name, wager, status, turn_order,
                               payout, survived_rounds, joined_at
                        FROM eclipse_discord_chamber_players
                        WHERE session_id = $1 ORDER BY joined_at, discord_user_id
                        """, session["id"],
                    )
                    if not remaining:
                        await conn.execute(
                            "UPDATE eclipse_discord_chamber_sessions SET status = 'cancelled', pot = 0, ended_at = $2 WHERE id = $1",
                            session["id"], int(time.time() * 1000),
                        )
                        session["status"] = "cancelled"
                        session["pot"] = 0
                    else:
                        if host_id == str(user_id):
                            host_id = str(remaining[0]["discord_user_id"])
                        await conn.execute(
                            "UPDATE eclipse_discord_chamber_sessions SET pot = $2, host_id = $3 WHERE id = $1",
                            session["id"], pot, host_id,
                        )
                        session["pot"] = pot
                        session["host_id"] = host_id
                    session["players"] = {
                        str(p["discord_user_id"]): {
                            "user_id": str(p["discord_user_id"]), "name": str(p["display_name"] or "Player"),
                            "wager": int(p["wager"]), "status": str(p["status"]),
                            "turn_order": p["turn_order"], "payout": int(p["payout"]),
                            "survived_rounds": int(p["survived_rounds"]), "ready": False,
                        } for p in remaining
                    }
            if session["status"] == "cancelled":
                self.sessions.pop(scope_id, None)
            return session

    async def start(self, scope_id: str, user_id: str) -> dict:
        async with self._lock(scope_id):
            session = self.sessions.get(scope_id) or await self.load_session(scope_id)
            if not session:
                raise ValueError("No open chamber lobby.")
            if user_id != session["host_id"]:
                raise ValueError("Only the host can seal the chamber.")
            if session["status"] == "active":
                return session
            if session["status"] != "lobby":
                raise ValueError("No open chamber lobby.")
            min_players, _min_bet = self._limits(session["mode"])
            if len(session["players"]) < min_players:
                raise ValueError(f"The chamber needs at least {min_players} players.")
            order = list(session["players"])
            secrets.SystemRandom().shuffle(order)
            async with self.pool.acquire() as conn:
                async with conn.transaction():
                    row = await conn.fetchrow(
                        "SELECT status FROM eclipse_discord_chamber_sessions WHERE id = $1 FOR UPDATE",
                        session["id"],
                    )
                    if not row:
                        raise ValueError("The chamber no longer exists.")
                    if row["status"] == "active":
                        players = await conn.fetch(
                            "SELECT discord_user_id, turn_order FROM eclipse_discord_chamber_players WHERE session_id = $1 ORDER BY turn_order",
                            session["id"],
                        )
                        order = [str(item["discord_user_id"]) for item in players]
                        for item in players:
                            player_id = str(item["discord_user_id"])
                            if player_id in session["players"]:
                                session["players"][player_id]["turn_order"] = int(item["turn_order"])
                        session["status"] = "active"
                        session["phase"] = "resolving"
                        session["order"] = order
                        self._spawn(scope_id, self._run_round_after(scope_id, 2.5))
                        return session
                    if row["status"] != "lobby":
                        raise ValueError("The lobby is already closed.")
                    await conn.execute(
                        "UPDATE eclipse_discord_chamber_sessions SET status = 'active', started_at = $2 WHERE id = $1",
                        session["id"], int(time.time() * 1000),
                    )
                    for index, player_id in enumerate(order, 1):
                        await conn.execute(
                            "UPDATE eclipse_discord_chamber_players SET turn_order = $3 WHERE session_id = $1 AND discord_user_id = $2",
                            session["id"], player_id, index,
                        )
                        session["players"][player_id]["turn_order"] = index
            session["status"] = "active"
            session["phase"] = "resolving"
            session["order"] = order
            self._spawn(scope_id, self._run_round_after(scope_id, 2.5))
            return session

    async def _run_round_after(self, scope_id: str, delay: float) -> None:
        await asyncio.sleep(delay)
        await self.run_round(scope_id)

    async def run_round(self, scope_id: str) -> None:
        async with self._lock(scope_id):
            session = self.sessions.get(scope_id)
            if not session or session["status"] != "active":
                return
            alive = self._alive(session)
            for player in alive:
                player["ready"] = False
            if len(alive) <= 1:
                await self._finish(scope_id, session)
                return
            session["phase"] = "resolving"
            total = sum(player["wager"] for player in alive)
            weights = elimination_weights([player["wager"] for player in alive])
            total_weight = sum(weights)
            if total_weight <= 0:
                return
            draw = secrets.randbelow(total_weight)
            doomed = alive[-1]
            for player, weight in zip(alive, weights):
                draw -= weight
                if draw < 0:
                    doomed = player
                    break
            doom_index = alive.index(doomed)
            turns = alive[:doom_index + 1]
            survivors = [player for player in alive if player["user_id"] != doomed["user_id"]]
            round_no = session["round"] + 1
            already_recorded = False
            try:
                async with self.pool.acquire() as conn:
                    async with conn.transaction():
                        row = await conn.fetchrow(
                            "SELECT current_round, status FROM eclipse_discord_chamber_sessions WHERE id = $1 FOR UPDATE",
                            session["id"],
                        )
                        if not row or row["status"] != "active":
                            return
                        if int(row["current_round"]) > round_no:
                            return
                        if int(row["current_round"]) == round_no:
                            round_rows = await conn.fetch(
                                "SELECT discord_user_id, outcome FROM eclipse_discord_chamber_rounds WHERE session_id = $1 AND round_number = $2 ORDER BY id",
                                session["id"], round_no,
                            )
                            player_rows = await conn.fetch(
                                "SELECT discord_user_id, status, survived_rounds FROM eclipse_discord_chamber_players WHERE session_id = $1",
                                session["id"],
                            )
                            status_by_id = {str(item["discord_user_id"]): item for item in player_rows}
                            for player_id, player_state in status_by_id.items():
                                if player_id in session["players"]:
                                    session["players"][player_id]["status"] = str(player_state["status"])
                                    session["players"][player_id]["survived_rounds"] = int(player_state["survived_rounds"])
                            turns = [session["players"][str(item["discord_user_id"])] for item in round_rows
                                     if str(item["discord_user_id"]) in session["players"]]
                            eliminated_id = next((str(item["discord_user_id"]) for item in round_rows
                                                  if item["outcome"] == "eliminated"), None)
                            if not eliminated_id or eliminated_id not in session["players"]:
                                return
                            doomed = session["players"][eliminated_id]
                            survivors = [player for player in session["players"].values()
                                         if player["status"] == "alive"]
                            already_recorded = True
                        if not already_recorded:
                            await conn.execute(
                                """
                                UPDATE eclipse_discord_chamber_players
                                SET status = 'eliminated', eliminated_at = $3
                                WHERE session_id = $1 AND discord_user_id = $2 AND status = 'alive'
                                """, session["id"], doomed["user_id"], int(time.time() * 1000),
                            )
                            await conn.execute(
                                """
                                UPDATE eclipse_discord_chamber_players
                                SET survived_rounds = survived_rounds + 1
                                WHERE session_id = $1 AND discord_user_id = ANY($2::text[]) AND status = 'alive'
                                """, session["id"], [p["user_id"] for p in survivors],
                            )
                            for player in turns:
                                await conn.execute(
                                    """
                                    INSERT INTO eclipse_discord_chamber_rounds
                                      (session_id, round_number, discord_user_id, outcome, created_at)
                                    VALUES ($1, $2, $3, $4, $5)
                                    """, session["id"], round_no, player["user_id"],
                                    "eliminated" if player["user_id"] == doomed["user_id"] else "survived",
                                    int(time.time() * 1000),
                                )
                            await conn.execute(
                                "UPDATE eclipse_discord_chamber_sessions SET current_round = $2 WHERE id = $1",
                                session["id"], round_no,
                            )
            except Exception as error:
                session["retry_count"] = int(session.get("retry_count", 0)) + 1
                if self.logger:
                    self.logger.error("[DISCORD CHAMBER] round persistence failed (%s/%s): %s",
                                      session["retry_count"], MAX_ROUND_RETRIES, type(error).__name__)
                if session["retry_count"] > MAX_ROUND_RETRIES:
                    await self._send(
                        scope_id,
                        "🌑 THE CHAMBER IS JAMMED.\nAll wagers remain safe in Neon. An operator must inspect the session before it can resume.",
                    )
                    return
                self._spawn(scope_id, self._retry_round(scope_id))
                return
            session["retry_count"] = 0
            if not already_recorded:
                doomed["status"] = "eliminated"
                for player in survivors:
                    player["survived_rounds"] += 1
            session["round"] = round_no
            session["phase"] = "reveal"

        await self._reveal_round(scope_id, session, round_no, turns, doomed, survivors)
        if len(survivors) <= 1:
            await self._finish(scope_id, session)
            return
        async with self._lock(scope_id):
            current = self.sessions.get(scope_id)
            if current is not session or session["status"] != "active":
                return
            session["phase"] = "decision"
            session["decision_ends_at"] = int(time.time()) + DECISION_SECONDS
        offers = "\n".join(
            f"◆ {player['name']} · cash-out offer {self._cashout_offer(session, player):,}"
            for player in survivors
        )
        await self._send(
            scope_id,
            f"🌑 THE CHAMBER REMAINS OPEN\n{offers}\n"
            f"Survivors have {DECISION_SECONDS}s to /chamber cashout or /chamber continue. "
            "No response means continue.",
        )
        self._spawn(scope_id, self._decision_expiry(scope_id, session["round"]))

    async def _retry_round(self, scope_id: str) -> None:
        await asyncio.sleep(RETRY_SECONDS)
        session = self.sessions.get(scope_id)
        if session and session["status"] == "active" and session["phase"] == "resolving":
            await self.run_round(scope_id)

    async def _reveal_round(self, scope_id: str, session: dict, round_no: int,
                            turns: list[dict], doomed: dict, survivors: list[dict]) -> None:
        channel = await self._channel(session["channel_id"])
        if channel is None:
            return
        roman = self._roman(round_no)
        message = None
        try:
            message = await asyncio.wait_for(
                channel.send(
                    f"🌑 LAST CHAMBER · ROUND {roman}\n"
                    "The chamber is turning. The result is sealed."
                ),
                timeout=20,
            )
        except Exception as error:
            if self.logger:
                self.logger.warning("[DISCORD CHAMBER] round-open send failed: %s", type(error).__name__)
        await asyncio.sleep(REVEAL_MIN_SECONDS + random.random() * REVEAL_JITTER_SECONDS)
        result_text = (
            f"🌑 LAST CHAMBER · ROUND {roman}\n"
            + "\n".join(
                f"{'☠' if player['user_id'] == doomed['user_id'] else '◇'} {player['name'][:18]}"
                for player in turns
            )
            + f"\n\n☠ {doomed['name']} HAS FALLEN.\n"
            f"Wager forfeited: {doomed['wager']:,}\n"
            f"Survivors: {len(survivors)} · Current pot: {session['pot']:,}"
        )
        shown = False
        if message is not None:
            try:
                await asyncio.wait_for(message.edit(content=result_text), timeout=10)
                shown = True
            except Exception:
                shown = False
        if not shown:
            await self._send(scope_id, result_text)

    def _roman(self, value: int) -> str:
        table = ((10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I"))
        number = max(1, int(value))
        result = ""
        for amount, symbol in table:
            while number >= amount:
                result += symbol
                number -= amount
        return result

    async def _decision_expiry(self, scope_id: str, expected_round: int) -> None:
        await asyncio.sleep(DECISION_SECONDS)
        session = self.sessions.get(scope_id)
        if (not session or session["phase"] != "decision"
                or session["round"] != expected_round):
            return
        await self.run_round(scope_id)

    async def continue_game(self, scope_id: str, user_id: str) -> dict:
        async with self._lock(scope_id):
            session = self.sessions.get(scope_id)
            if not session or session["status"] != "active" or session["phase"] != "decision":
                raise ValueError("The chamber is not accepting decisions.")
            player = session["players"].get(user_id)
            if not player or player["status"] != "alive":
                raise ValueError("You are not alive in this chamber.")
            if player["ready"]:
                raise ValueError("You already chose to continue.")
            player["ready"] = True
            alive = self._alive(session)
            all_ready = all(p["ready"] for p in alive)
        if all_ready:
            await self.run_round(scope_id)
        return session

    async def cashout(self, scope_id: str, user_id: str) -> dict:
        async with self._lock(scope_id):
            session = self.sessions.get(scope_id)
            if not session or session["status"] != "active" or session["phase"] != "decision":
                raise ValueError("Cash-out is only available between rounds.")
            player = session["players"].get(user_id)
            if not player:
                raise ValueError("You are not in this chamber.")
            async with self.pool.acquire() as conn:
                async with conn.transaction():
                    row = await conn.fetchrow(
                        "SELECT status, pot FROM eclipse_discord_chamber_sessions WHERE id = $1 FOR UPDATE",
                        session["id"],
                    )
                    if not row or row["status"] != "active":
                        raise ValueError("The chamber has already ended.")
                    db_player = await conn.fetchrow(
                        """
                        SELECT status, wager, payout FROM eclipse_discord_chamber_players
                        WHERE session_id = $1 AND discord_user_id = $2 FOR UPDATE
                        """, session["id"], str(user_id),
                    )
                    if not db_player:
                        raise ValueError("You are not in this chamber.")
                    if db_player["status"] == "cashed_out":
                        amount = int(db_player["payout"])
                        session["pot"] = int(row["pot"])
                    elif db_player["status"] == "alive":
                        alive_rows = await conn.fetch(
                            """
                            SELECT discord_user_id, wager FROM eclipse_discord_chamber_players
                            WHERE session_id = $1 AND status = 'alive'
                            """, session["id"],
                        )
                        amount = cashout_offer(
                            int(row["pot"]), int(db_player["wager"]),
                            [int(item["wager"]) for item in alive_rows], session["round"],
                        )
                        await conn.execute(
                            """
                            UPDATE eclipse_discord_chamber_players
                            SET status = 'cashed_out', payout = $3
                            WHERE session_id = $1 AND discord_user_id = $2 AND status = 'alive'
                            """, session["id"], str(user_id), amount,
                        )
                        new_pot = max(0, int(row["pot"]) - amount)
                        await conn.execute(
                            "UPDATE eclipse_discord_chamber_sessions SET pot = $2 WHERE id = $1",
                            session["id"], new_pot,
                        )
                        await conn.execute(
                            "UPDATE eclipse_discord_game_profiles SET balance = balance + $3, updated_at = NOW() WHERE guild_or_scope_id = $1 AND discord_user_id = $2",
                            session["wallet_scope_id"], str(user_id), amount,
                        )
                        session["pot"] = new_pot
                    else:
                        raise ValueError("You are no longer alive in this chamber.")
            player["status"] = "cashed_out"
            player["payout"] = amount
            alive = self._alive(session)
        if len(alive) == 1:
            await self._finish(scope_id, session)
        elif alive and all(item["ready"] for item in alive):
            await self.run_round(scope_id)
        return {"amount": amount, "session": session}

    async def _finish(self, scope_id: str, session: dict) -> None:
        alive = self._alive(session)
        if len(alive) != 1:
            return
        winner = alive[0]
        session["phase"] = "settling"
        already_settled = False
        try:
            async with self.pool.acquire() as conn:
                async with conn.transaction():
                    row = await conn.fetchrow(
                        "SELECT status, pot, winner_id FROM eclipse_discord_chamber_sessions WHERE id = $1 FOR UPDATE",
                        session["id"],
                    )
                    if not row:
                        return
                    if row["status"] == "ended":
                        already_settled = True
                        prize = int(row["pot"])
                    elif row["status"] == "active":
                        prize = int(row["pot"])
                    else:
                        return
                    if not already_settled:
                        await conn.execute(
                            """
                            UPDATE eclipse_discord_chamber_sessions
                            SET status = 'ended', ended_at = $2, winner_id = $3
                            WHERE id = $1
                            """, session["id"], int(time.time() * 1000), winner["user_id"],
                        )
                        await conn.execute(
                            """
                            UPDATE eclipse_discord_chamber_players
                            SET status = 'winner', payout = $3
                            WHERE session_id = $1 AND discord_user_id = $2
                            """, session["id"], winner["user_id"], prize,
                        )
                        await conn.execute(
                            "UPDATE eclipse_discord_game_profiles SET balance = balance + $3, updated_at = NOW() WHERE guild_or_scope_id = $1 AND discord_user_id = $2",
                            session["wallet_scope_id"], winner["user_id"], prize,
                        )
        except Exception as error:
            session["finish_retry_count"] = int(session.get("finish_retry_count", 0)) + 1
            if self.logger:
                self.logger.error("[DISCORD CHAMBER] winner settlement failed (%s/%s): %s",
                                  session["finish_retry_count"], MAX_ROUND_RETRIES, type(error).__name__)
            if session["finish_retry_count"] <= MAX_ROUND_RETRIES:
                self._spawn(scope_id, self._retry_finish(scope_id))
            else:
                await self._send(
                    scope_id,
                    "🌑 THE CHAMBER CANNOT PAY OUT YET.\nThe winner's pot remains safe in Neon. An operator must inspect the session.",
                )
            return
        session["finish_retry_count"] = 0
        session["status"] = "ended"
        session["phase"] = "done"
        session["pot"] = prize
        winner["status"] = "winner"
        winner["payout"] = prize
        await self._send(
            scope_id,
            f"🌑 LAST CHAMBER · FINAL RESULT\n🏆 {winner['name']} SURVIVES.\n"
            f"Prize: {prize:,} coins\nOriginal wager: {winner['wager']:,}\n"
            f"Net gain: {prize - winner['wager']:+,}",
        )
        self.sessions.pop(scope_id, None)

    async def _retry_finish(self, scope_id: str) -> None:
        await asyncio.sleep(RETRY_SECONDS)
        session = self.sessions.get(scope_id)
        if session and session["status"] == "active" and session["phase"] == "settling":
            await self._finish(scope_id, session)

    async def cancel(self, scope_id: str, user_id: str, is_admin: bool = False) -> int:
        async with self._lock(scope_id):
            session = self.sessions.get(scope_id)
            if not session or session["status"] != "lobby":
                raise ValueError("Only an open lobby can be cancelled.")
            if user_id != session["host_id"] and not is_admin:
                raise ValueError("Only the host or a server administrator can cancel the lobby.")
            refunded = 0
            async with self.pool.acquire() as conn:
                async with conn.transaction():
                    row = await conn.fetchrow(
                        "SELECT status FROM eclipse_discord_chamber_sessions WHERE id = $1 FOR UPDATE",
                        session["id"],
                    )
                    if not row or row["status"] != "lobby":
                        raise ValueError("The lobby is already closed.")
                    for player in session["players"].values():
                        await conn.execute(
                            "UPDATE eclipse_discord_game_profiles SET balance = balance + $3 WHERE guild_or_scope_id = $1 AND discord_user_id = $2",
                            session["wallet_scope_id"], player["user_id"], player["wager"],
                        )
                        await conn.execute(
                            "UPDATE eclipse_discord_chamber_players SET status = 'refunded', payout = wager WHERE session_id = $1 AND discord_user_id = $2",
                            session["id"], player["user_id"],
                        )
                        refunded += 1
                    await conn.execute(
                        "UPDATE eclipse_discord_chamber_sessions SET status = 'cancelled', pot = 0, ended_at = $2 WHERE id = $1",
                        session["id"], int(time.time() * 1000),
                    )
            session["status"] = "cancelled"
            self.sessions.pop(scope_id, None)
            return refunded

    async def _lobby_expiry(self, scope_id: str, seconds: int) -> None:
        await asyncio.sleep(max(0, seconds))
        session = self.sessions.get(scope_id)
        if not session or session["status"] != "lobby":
            return
        try:
            channel = await self._channel(session["channel_id"])
            refunded = await self.cancel(scope_id, session["host_id"])
            if channel is not None:
                await channel.send(f"🌑 THE CHAMBER HAS CLOSED. {refunded} lobby wager(s) were refunded.")
        except Exception as error:
            if self.logger:
                self.logger.error("[DISCORD CHAMBER] lobby expiry failed: %s", type(error).__name__)

    async def _resume(self, scope_id: str) -> None:
        await asyncio.sleep(5)
        session = self.sessions.get(scope_id)
        if not session or session["status"] != "active":
            return
        await self._send(scope_id, "🌑 THE CHAMBER FLICKERS BACK TO LIFE. The game resumes.")
        await asyncio.sleep(3)
        await self.run_round(scope_id)


    async def history(self, scope_id: str, user_id: str) -> dict:
        async with self.pool.acquire() as conn:
            totals = await conn.fetchrow(
                """
                SELECT COUNT(*)::int AS games,
                       COALESCE(SUM(p.survived_rounds), 0)::int AS survived,
                       COUNT(*) FILTER (WHERE p.status = 'winner')::int AS victories,
                       COUNT(*) FILTER (WHERE p.status = 'eliminated')::int AS eliminations,
                       COALESCE(SUM(GREATEST(p.payout - p.wager, 0)), 0)::bigint AS coins_won,
                       COALESCE(SUM(GREATEST(p.wager - p.payout, 0)), 0)::bigint AS coins_lost
                FROM eclipse_discord_chamber_players p
                JOIN eclipse_discord_chamber_sessions s ON s.id = p.session_id
                WHERE p.scope_id = $1 AND p.discord_user_id = $2 AND s.status = 'ended'
                """, str(scope_id), str(user_id),
            )
            recent = await conn.fetch(
                """
                SELECT s.id, p.status, p.wager, p.payout, p.survived_rounds
                FROM eclipse_discord_chamber_players p
                JOIN eclipse_discord_chamber_sessions s ON s.id = p.session_id
                WHERE p.scope_id = $1 AND p.discord_user_id = $2 AND s.status = 'ended'
                ORDER BY s.ended_at DESC LIMIT 5
                """, str(scope_id), str(user_id),
            )
        return {"totals": dict(totals or {}), "recent": [dict(row) for row in recent]}

    async def rules(self) -> str:
        return (
            "🌑 LAST CHAMBER RULES\n"
            "2–8 players wager 100,000–2,000,000 coins into one pot. "
            "Jackpot mode requires 4–8 players and 500,000+ each. "
            "Elimination odds are weighted so each player's chance to survive is proportional to their wager. "
            "After each round, survivors may cash out 25%, 40%, 60%, then 80% of their fair share, "
            "or continue. One survivor takes the remaining pot. Lobby wagers are refunded if cancelled."
        )

    async def shutdown(self) -> None:
        for group in self.tasks.values():
            for task in group:
                task.cancel()
        self.tasks.clear()

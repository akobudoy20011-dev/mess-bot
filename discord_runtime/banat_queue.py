"""Restart-safe Discord Banat queues backed by PostgreSQL.

Delivery is at-least-once: a process crash after Discord accepts a message but
before PostgreSQL records it can repeat the most recent item on recovery.
"""
from __future__ import annotations

import asyncio
import json
from typing import Awaitable, Callable


class DurableBanatQueue:
    def __init__(self, pool, sender: Callable[[str, str], Awaitable[None]], logger=None):
        self.pool = pool
        self.sender = sender
        self.logger = logger
        self.tasks: dict[int, asyncio.Task] = {}
        self.closed = False

    async def initialize(self) -> None:
        async with self.pool.acquire() as connection:
            await connection.execute("""
                CREATE TABLE IF NOT EXISTS eclipse_discord_banat_queues (
                    id BIGSERIAL PRIMARY KEY,
                    guild_id TEXT NOT NULL,
                    channel_id TEXT NOT NULL,
                    created_by TEXT NOT NULL,
                    mode TEXT NOT NULL CHECK (mode IN ('normal', 'dogmode', 'custom')),
                    messages JSONB NOT NULL,
                    next_index INTEGER NOT NULL DEFAULT 0,
                    sent_count INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'completed', 'stopped', 'failed')),
                    interval_seconds DOUBLE PRECISION NOT NULL DEFAULT 2.5,
                    last_error TEXT,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            await connection.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS eclipse_discord_banat_one_active_per_channel
                ON eclipse_discord_banat_queues(guild_id, channel_id)
                WHERE status = 'active'
            """)

    async def start(self, guild_id: str, channel_id: str, created_by: str,
                    mode: str, messages: list[str], interval_seconds: float = 2.5) -> dict:
        if mode not in {"normal", "dogmode", "custom"}:
            raise ValueError("Unsupported Banat mode.")
        if not messages or len(messages) > 200:
            raise ValueError("Banat queues must contain between 1 and 200 messages.")
        if mode == "normal" and len(messages) > 100:
            raise ValueError("Normal Spam is limited to 100 messages.")
        if mode == "custom" and len(messages) != 1:
            raise ValueError("Custom Text sends exactly one message.")
        safe_messages = [str(item).strip()[:1900] for item in messages]
        if any(not item for item in safe_messages):
            raise ValueError("Banat queue messages cannot be empty.")
        interval = min(30.0, max(1.0, float(interval_seconds)))
        async with self.pool.acquire() as connection:
            try:
                row = await connection.fetchrow("""
                    INSERT INTO eclipse_discord_banat_queues
                      (guild_id, channel_id, created_by, mode, messages, interval_seconds)
                    VALUES ($1, $2, $3, $4, $5::jsonb, $6)
                    RETURNING id, status, sent_count, jsonb_array_length(messages) AS total
                """, str(guild_id), str(channel_id), str(created_by), mode,
                    json.dumps(safe_messages), interval)
            except Exception as error:
                if "eclipse_discord_banat_one_active_per_channel" in str(error):
                    raise RuntimeError("A Banat queue is already active in this channel.") from error
                raise
        queue_id = int(row["id"])
        self._launch(queue_id)
        return {"id": queue_id, "status": row["status"], "sent_count": int(row["sent_count"]),
                "total": int(row["total"])}

    def _launch(self, queue_id: int) -> None:
        task = self.tasks.get(queue_id)
        if task is None or task.done():
            self.tasks[queue_id] = asyncio.create_task(self._run(queue_id))

    async def resume(self) -> int:
        async with self.pool.acquire() as connection:
            rows = await connection.fetch(
                "SELECT id FROM eclipse_discord_banat_queues WHERE status = 'active' ORDER BY id"
            )
        for row in rows:
            self._launch(int(row["id"]))
        return len(rows)

    async def status(self, guild_id: str, channel_id: str) -> dict | None:
        async with self.pool.acquire() as connection:
            row = await connection.fetchrow("""
                SELECT id, status, sent_count, jsonb_array_length(messages) AS total
                FROM eclipse_discord_banat_queues
                WHERE guild_id = $1 AND channel_id = $2 AND status = 'active'
                ORDER BY id DESC LIMIT 1
            """, str(guild_id), str(channel_id))
        if not row:
            return None
        return {"id": int(row["id"]), "status": str(row["status"]),
                "sent_count": int(row["sent_count"]), "total": int(row["total"])}

    async def stop(self, guild_id: str, channel_id: str) -> bool:
        async with self.pool.acquire() as connection:
            row = await connection.fetchrow("""
                UPDATE eclipse_discord_banat_queues SET status = 'stopped', updated_at = NOW()
                WHERE id = (
                    SELECT id FROM eclipse_discord_banat_queues
                    WHERE guild_id = $1 AND channel_id = $2 AND status = 'active'
                    ORDER BY id DESC LIMIT 1
                )
                RETURNING id
            """, str(guild_id), str(channel_id))
        if not row:
            return False
        task = self.tasks.get(int(row["id"]))
        if task and not task.done():
            task.cancel()
        return True

    async def _run(self, queue_id: int) -> None:
        try:
            while not self.closed:
                async with self.pool.acquire() as connection:
                    row = await connection.fetchrow("""
                        SELECT guild_id, channel_id, messages, next_index, status, interval_seconds
                        FROM eclipse_discord_banat_queues WHERE id = $1
                    """, queue_id)
                if not row or row["status"] != "active":
                    return
                messages = row["messages"]
                if isinstance(messages, str):
                    messages = json.loads(messages)
                index = int(row["next_index"])
                if index >= len(messages):
                    async with self.pool.acquire() as connection:
                        await connection.execute("""
                            UPDATE eclipse_discord_banat_queues
                            SET status = 'completed', updated_at = NOW()
                            WHERE id = $1 AND status = 'active'
                        """, queue_id)
                    return
                await self.sender(str(row["channel_id"]), str(messages[index]))
                async with self.pool.acquire() as connection:
                    await connection.execute("""
                        UPDATE eclipse_discord_banat_queues
                        SET next_index = $2, sent_count = $2, updated_at = NOW()
                        WHERE id = $1 AND status = 'active' AND next_index = $3
                    """, queue_id, index + 1, index)
                if index + 1 < len(messages):
                    await asyncio.sleep(float(row["interval_seconds"]))
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if self.logger:
                self.logger.exception("Discord Banat queue %s failed", queue_id)
            async with self.pool.acquire() as connection:
                await connection.execute("""
                    UPDATE eclipse_discord_banat_queues
                    SET status = 'failed', last_error = $2, updated_at = NOW()
                    WHERE id = $1 AND status = 'active'
                """, queue_id, type(error).__name__[:120])
        finally:
            self.tasks.pop(queue_id, None)

    async def shutdown(self) -> None:
        self.closed = True
        tasks = list(self.tasks.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self.tasks.clear()

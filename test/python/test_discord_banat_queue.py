import asyncio
import json
import unittest

from discord_runtime.banat_queue import DurableBanatQueue


class _Acquire:
    def __init__(self, connection):
        self.connection = connection

    async def __aenter__(self):
        return self.connection

    async def __aexit__(self, *_):
        return False


class _Connection:
    def __init__(self, database):
        self.database = database

    async def execute(self, query, *args):
        normalized = " ".join(query.split())
        if normalized.startswith("UPDATE eclipse_discord_banat_queues SET status = 'completed'"):
            row = self.database["rows"].get(int(args[0]))
            if row and row["status"] == "active":
                row["status"] = "completed"
        elif normalized.startswith("UPDATE eclipse_discord_banat_queues SET status = 'stopped'"):
            guild_id, channel_id = args
            for row in self.database["rows"].values():
                if row["guild_id"] == guild_id and row["channel_id"] == channel_id and row["status"] == "active":
                    row["status"] = "stopped"
                    break
        elif normalized.startswith("UPDATE eclipse_discord_banat_queues SET next_index"):
            queue_id, next_index, expected = args
            row = self.database["rows"].get(int(queue_id))
            if row and row["status"] == "active" and row["next_index"] == expected:
                row["next_index"] = next_index
                row["sent_count"] = next_index
        elif normalized.startswith("UPDATE eclipse_discord_banat_queues SET status = 'failed'"):
            queue_id, error_name = args
            row = self.database["rows"].get(int(queue_id))
            if row and row["status"] == "active":
                row["status"] = "failed"
                row["last_error"] = error_name
        return "OK"

    async def fetchrow(self, query, *args):
        normalized = " ".join(query.split())
        if normalized.startswith("INSERT INTO eclipse_discord_banat_queues"):
            guild_id, channel_id, created_by, mode, raw_messages, interval = args
            if any(r["guild_id"] == guild_id and r["channel_id"] == channel_id and r["status"] == "active"
                   for r in self.database["rows"].values()):
                raise RuntimeError("eclipse_discord_banat_one_active_per_channel")
            queue_id = self.database["next_id"]
            self.database["next_id"] += 1
            messages = json.loads(raw_messages)
            row = {"id": queue_id, "guild_id": guild_id, "channel_id": channel_id,
                   "created_by": created_by, "mode": mode, "messages": messages,
                   "next_index": 0, "sent_count": 0, "status": "active",
                   "interval_seconds": interval}
            self.database["rows"][queue_id] = row
            return {"id": queue_id, "status": "active", "sent_count": 0, "total": len(messages)}
        if normalized.startswith("SELECT guild_id, channel_id, messages"):
            row = self.database["rows"].get(int(args[0]))
            return dict(row) if row else None
        if normalized.startswith("SELECT id, status, sent_count"):
            guild_id, channel_id = args
            rows = [r for r in self.database["rows"].values()
                    if r["guild_id"] == guild_id and r["channel_id"] == channel_id and r["status"] == "active"]
            if not rows:
                return None
            row = rows[-1]
            return {"id": row["id"], "status": row["status"],
                    "sent_count": row["sent_count"], "total": len(row["messages"])}
        if normalized.startswith("UPDATE eclipse_discord_banat_queues SET status = 'stopped'"):
            guild_id, channel_id = args
            for row in self.database["rows"].values():
                if row["guild_id"] == guild_id and row["channel_id"] == channel_id and row["status"] == "active":
                    row["status"] = "stopped"
                    return {"id": row["id"]}
            return None
        return None

    async def fetch(self, query, *args):
        return [{"id": row["id"]} for row in self.database["rows"].values() if row["status"] == "active"]


class _Pool:
    def __init__(self):
        self.database = {"rows": {}, "next_id": 1}
        self.connection = _Connection(self.database)

    def acquire(self):
        return _Acquire(self.connection)


class DurableBanatQueueTests(unittest.IsolatedAsyncioTestCase):
    async def test_start_and_completion_are_persisted(self):
        pool = _Pool()
        sent = []

        async def sender(channel_id, content):
            sent.append((channel_id, content))

        queue = DurableBanatQueue(pool, sender)
        await queue.initialize()
        result = await queue.start("guild", "channel", "owner", "normal", ["one", "two"], 0.01)
        task = queue.tasks[result["id"]]
        await task
        row = pool.database["rows"][result["id"]]
        self.assertEqual(sent, [("channel", "one"), ("channel", "two")])
        self.assertEqual(row["status"], "completed")
        self.assertEqual(row["sent_count"], 2)
        await queue.shutdown()

    async def test_resume_replays_active_queue_after_restart(self):
        pool = _Pool()
        pool.database["rows"][1] = {
            "id": 1, "guild_id": "guild", "channel_id": "channel", "created_by": "owner",
            "mode": "dogmode", "messages": ["remaining"], "next_index": 0,
            "sent_count": 0, "status": "active", "interval_seconds": 0.01,
        }
        pool.database["next_id"] = 2
        sent = []

        async def sender(channel_id, content):
            sent.append((channel_id, content))

        queue = DurableBanatQueue(pool, sender)
        await queue.initialize()
        self.assertEqual(await queue.resume(), 1)
        await queue.tasks[1]
        self.assertEqual(sent, [("channel", "remaining")])
        self.assertEqual(pool.database["rows"][1]["status"], "completed")
        await queue.shutdown()

    async def test_queue_limits_and_custom_exactness(self):
        queue = DurableBanatQueue(None, lambda *_: None)
        with self.assertRaises(ValueError):
            await queue.start("g", "c", "u", "normal", ["x"] * 101)
        with self.assertRaises(ValueError):
            await queue.start("g", "c", "u", "custom", ["x", "y"])
        with self.assertRaises(ValueError):
            await queue.start("g", "c", "u", "dogmode", [""])

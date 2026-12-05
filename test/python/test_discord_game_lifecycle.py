import asyncio
import unittest

from discord_runtime.main import (
    GAME_START_LOCKS, ExamView, SessionView, serialize_game_start, serialized_action,
)


class FakeResponse:
    def __init__(self):
        self.messages = []

    async def send_message(self, content, **kwargs):
        self.messages.append(("send", content, kwargs))

    async def edit_message(self, **kwargs):
        self.messages.append(("edit", kwargs))


class FakeUser:
    id = 123


class FakeInteraction:
    def __init__(self):
        self.user = FakeUser()
        self.guild_id = 456
        self.channel_id = 789
        self.response = FakeResponse()


class GameLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def test_terminal_view_action_cannot_run_twice_concurrently(self):
        class ProbeView(SessionView):
            def __init__(self):
                super().__init__(123, "456")
                self.calls = 0

            @serialized_action
            async def finish_game(self, interaction):
                self.calls += 1
                await asyncio.sleep(0.01)
                self.release()

        view = ProbeView()
        first, second = FakeInteraction(), FakeInteraction()
        await asyncio.gather(view.finish_game(first), view.finish_game(second))

        self.assertEqual(view.calls, 1)
        self.assertTrue(view.closed)
        self.assertEqual(len(second.response.messages), 1)

    async def test_simultaneous_game_starts_are_serialized_per_player(self):
        active = 0
        max_active = 0

        @serialize_game_start
        async def start(interaction):
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            await asyncio.sleep(0.01)
            active -= 1

        await asyncio.gather(
            start(FakeInteraction()),
            start(FakeInteraction()),
        )
        self.assertEqual(max_active, 1)
        self.assertEqual(GAME_START_LOCKS, {})

    async def test_timeout_waits_for_an_inflight_view_action(self):
        started = asyncio.Event()
        finish = asyncio.Event()

        class ProbeView(SessionView):
            def __init__(self):
                super().__init__(123, "456")

            @serialized_action
            async def update_game(self, interaction):
                started.set()
                await finish.wait()
                self.release()

        view = ProbeView()
        action = asyncio.create_task(view.update_game(FakeInteraction()))
        await started.wait()
        timeout = asyncio.create_task(view.on_timeout())
        await asyncio.sleep(0)
        self.assertFalse(timeout.done())

        finish.set()
        await asyncio.gather(action, timeout)
        self.assertTrue(view.closed)

    async def test_stale_exam_button_cannot_answer_the_next_question(self):
        questions = [
            ("q1", "First question?", ("A", "B"), 0, "Logic", "Easy"),
            ("q2", "Second question?", ("C", "D"), 1, "Logic", "Easy"),
        ]
        view = ExamView(123, "456", questions)
        stale_button = view.children[0]
        first, duplicate = FakeInteraction(), FakeInteraction()

        await asyncio.gather(
            stale_button.callback(first),
            stale_button.callback(duplicate),
        )

        self.assertEqual(view.index, 1)
        self.assertEqual(view.answered, 1)
        self.assertEqual(len(duplicate.response.messages), 1)
        self.assertEqual(duplicate.response.messages[0][0], "send")


if __name__ == "__main__":
    unittest.main()

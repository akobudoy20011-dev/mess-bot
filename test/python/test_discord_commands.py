import unittest

from discord_runtime.main import bot

class DiscordCommandRegistrationTests(unittest.TestCase):
    def test_core_game_and_economy_commands_are_registered(self):
        expected = {"games", "balance", "game", "daily", "work", "social", "exam", "chamber", "rpg"}
        actual = {command.name for command in bot.tree.get_commands()}
        self.assertTrue(expected.issubset(actual))

    def test_rpg_command_accepts_the_full_messenger_router_input(self):
        command = bot.tree.get_command("rpg")
        self.assertIsNotNone(command)
        options = {option.name: option for option in command.parameters}
        self.assertIn("command", options)
        self.assertIn("target", options)

    def test_game_command_exposes_messenger_game_set(self):
        command = bot.tree.get_command("game")
        self.assertIsNotNone(command)
        mode = next(option for option in command.parameters if option.name == "mode")
        values = {choice.value for choice in mode.choices}
        self.assertTrue({
            "rps", "roll", "coinflip", "guess", "trivia", "blackjack",
            "slots", "math", "riddle", "8ball", "exam",
        }.issubset(values))

    def test_exam_and_chamber_commands_are_registered(self):
        self.assertIsNotNone(bot.tree.get_command("exam"))
        self.assertIsNotNone(bot.tree.get_command("chamber"))

    def test_discord_message_content_intent_is_enabled(self):
        self.assertTrue(bot.intents.guild_messages)
        self.assertTrue(bot.intents.message_content)
        self.assertFalse(bot.intents.members)  # privileged intent stays opt-in by default
        self.assertTrue(hasattr(bot, "on_message"))

    def test_native_moderation_commands_are_registered(self):
        self.assertIsNotNone(bot.tree.get_command("ai"))
        self.assertIsNotNone(bot.tree.get_command("banat"))
        jaiden = bot.tree.get_command("jaiden")
        self.assertIsNotNone(jaiden)
        action = next(option for option in jaiden.parameters if option.name == "action")
        self.assertTrue({
            "set", "add", "remove", "list", "enable", "disable",
            "status", "force-start", "stop", "line",
        }.issubset({choice.value for choice in action.choices}))
        self.assertIsNotNone(bot.tree.get_command("automod"))
        self.assertIsNotNone(bot.tree.get_command("raidguard"))
        self.assertIsNotNone(bot.tree.get_command("moderate"))
        self.assertIsNotNone(bot.tree.get_command("unban"))
        self.assertIsNotNone(bot.tree.get_command("warnings"))

    def test_moderation_action_choices_cover_warn_timeout_kick_ban(self):
        command = bot.tree.get_command("moderate")
        action = next(option for option in command.parameters if option.name == "action")
        self.assertEqual(
            {choice.value for choice in action.choices},
            {"warn", "timeout", "kick", "ban"},
        )


    def test_games_exposes_menu_rules_and_status_actions(self):
        command = bot.tree.get_command("games")
        self.assertIsNotNone(command)
        action = next(option for option in command.parameters if option.name == "action")
        self.assertEqual({choice.value for choice in action.choices}, {"menu", "rules", "status"})

    def test_social_chaos_exposes_its_rules_mode(self):
        command = bot.tree.get_command("social")
        mode = next(option for option in command.parameters if option.name == "mode")
        self.assertIn("rules", {choice.value for choice in mode.choices})

    def test_social_chaos_command_exposes_social_games(self):
        command = bot.tree.get_command("social")
        self.assertIsNotNone(command)
        mode = next(option for option in command.parameters if option.name == "mode")
        values = {choice.value for choice in mode.choices}
        self.assertTrue({
            "rizz", "simp", "clown", "aura", "npc", "delulu", "menace",
            "grass", "bro", "roast", "compat", "ship", "battle",
        }.issubset(values))


    def test_every_public_gameplay_entrypoint_is_registered(self):
        expected = {
            "games", "balance", "game", "exam", "daily", "work",
            "social", "chamber", "rpg",
        }
        actual = {command.name for command in bot.tree.get_commands()}
        self.assertEqual(expected - actual, set())

    def test_game_command_exposes_every_supported_game_and_required_inputs(self):
        command = bot.tree.get_command("game")
        parameters = {option.name: option for option in command.parameters}
        mode_values = {choice.value for choice in parameters["mode"].choices}
        self.assertEqual(mode_values, {
            "rps", "roll", "coinflip", "guess", "trivia", "blackjack",
            "slots", "math", "riddle", "8ball", "exam",
        })
        self.assertTrue({
            "mode", "wager", "choice", "minimum", "maximum",
            "question", "tier", "sides",
        }.issubset(parameters))
        self.assertEqual(
            {choice.value for choice in parameters["choice"].choices},
            {"rock", "paper", "scissors", "heads", "tails"},
        )
        self.assertEqual(
            {choice.value for choice in parameters["tier"].choices},
            {"safe", "normal", "risky"},
        )

    def test_social_chaos_has_all_thirteen_modes(self):
        command = bot.tree.get_command("social")
        mode = next(option for option in command.parameters if option.name == "mode")
        self.assertEqual(
            {choice.value for choice in mode.choices},
            {
                "rizz", "simp", "clown", "aura", "npc", "delulu", "menace",
                "grass", "bro", "roast", "compat", "ship", "battle", "rules",
            },
        )

    def test_chamber_exposes_all_lobby_and_game_actions(self):
        command = bot.tree.get_command("chamber")
        action = next(option for option in command.parameters if option.name == "action")
        self.assertEqual(
            {choice.value for choice in action.choices},
            {
                "create", "join", "jackpot", "leave", "start", "status",
                "cashout", "continue", "cancel", "history", "rules",
            },
        )

    def test_exam_exposes_all_supported_tracks(self):
        command = bot.tree.get_command("exam")
        track = next(option for option in command.parameters if option.name == "track")
        self.assertEqual(
            {choice.value for choice in track.choices},
            {
                "mixed", "math", "english", "science", "physics",
                "chemistry", "biology", "logic", "geography",
            },
        )


    def test_each_messenger_social_command_has_a_native_discord_alias(self):
        expected = {
            "rizz", "simp", "clown", "aura", "npc", "delulu", "menace",
            "grass", "bro", "roast", "compat", "compatibility", "ship", "battle",
        }
        actual = {command.name for command in bot.tree.get_commands()}
        self.assertTrue(expected.issubset(actual))
        for name in ("compat", "compatibility", "ship", "battle"):
            command = bot.tree.get_command(name)
            self.assertEqual(
                {option.name for option in command.parameters},
                {"first", "second"},
            )
        for name in expected - {"compat", "compatibility", "ship", "battle"}:
            command = bot.tree.get_command(name)
            self.assertEqual(
                {option.name for option in command.parameters},
                {"target"},
            )


    def test_core_messenger_games_have_direct_discord_slash_commands(self):
        expected = {
            "rps", "roll", "coinflip", "guess", "trivia", "blackjack",
            "slots", "math", "riddle", "8ball", "flip", "slot", "bj", "8-ball",
        }
        actual = {command.name for command in bot.tree.get_commands()}
        self.assertTrue(expected.issubset(actual))

    def test_all_messenger_game_aliases_have_discord_entrypoints(self):
        actual = {command.name for command in bot.tree.get_commands()}
        self.assertTrue({
            "flip", "slot", "bj", "8-ball", "roulette", "lastchamber",
            "vibes", "socialgames", "compatibility",
        }.issubset(actual))

        for name in ("roulette", "lastchamber"):
            command = bot.tree.get_command(name)
            parameters = {option.name: option for option in command.parameters}
            self.assertEqual(
                {choice.value for choice in parameters["action"].choices},
                {
                    "create", "join", "jackpot", "leave", "start", "status",
                    "cashout", "continue", "cancel", "history", "rules",
                },
            )
            self.assertIn("wager", parameters)
            self.assertIn("mode", parameters)

    def test_direct_game_aliases_keep_their_required_inputs(self):
        expected_parameters = {
            "rps": {"choice"},
            "roll": {"wager", "sides", "tier"},
            "coinflip": {"wager", "choice"},
            "guess": {"minimum", "maximum", "wager"},
            "blackjack": {"wager"},
            "slots": {"wager"},
            "8ball": {"question"},
        }
        for name, expected in expected_parameters.items():
            with self.subTest(command=name):
                command = bot.tree.get_command(name)
                self.assertIsNotNone(command)
                self.assertEqual(
                    {option.name for option in command.parameters},
                    expected,
                )

if __name__ == "__main__":
    unittest.main()

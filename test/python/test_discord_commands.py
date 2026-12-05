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

if __name__ == "__main__":
    unittest.main()

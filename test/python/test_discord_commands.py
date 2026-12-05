import unittest

from discord_runtime.main import bot

class DiscordCommandRegistrationTests(unittest.TestCase):
    def test_core_game_and_economy_commands_are_registered(self):
        expected = {"games", "balance", "game", "daily", "work", "social", "exam", "chamber"}
        actual = {command.name for command in bot.tree.get_commands()}
        self.assertTrue(expected.issubset(actual))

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

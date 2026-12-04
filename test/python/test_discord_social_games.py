import unittest

from discord_runtime.social_games import render_social_game

class DiscordSocialChaosTests(unittest.TestCase):
    def test_single_player_profiles_are_deterministic(self):
        first = render_social_game("rizz", "Example Player")
        second = render_social_game("rizz", " example player ")
        self.assertEqual(first.split("Rizz: ")[1].split("%")[0], second.split("Rizz: ")[1].split("%")[0])
        self.assertIn("RIZZ PROFILE", first)
        self.assertIn("Archetype", first)

    def test_pair_games_include_both_players_and_a_verdict(self):
        for mode in ("compat", "ship", "battle"):
            result = render_social_game(mode, "Alice", "Bob")
            self.assertIn("Alice", result)
            self.assertIn("Bob", result)
            self.assertGreater(len(result), 100)

    def test_all_single_target_social_games_are_registered(self):
        for mode in ("rizz", "simp", "clown", "aura", "npc", "delulu", "menace", "grass", "bro", "roast"):
            self.assertTrue(render_social_game(mode, "Player"))

if __name__ == "__main__":
    unittest.main()

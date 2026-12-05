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


    def test_every_single_target_social_mode_renders(self):
        for mode in ("rizz", "simp", "clown", "aura", "npc", "delulu",
                     "menace", "grass", "bro", "roast"):
            with self.subTest(mode=mode):
                result = render_social_game(mode, "Player One")
                self.assertIsInstance(result, str)
                self.assertGreater(len(result), 80)

    def test_pair_modes_require_two_names_and_render_with_two_names(self):
        for mode in ("compat", "ship", "battle"):
            with self.subTest(mode=mode):
                with self.assertRaises(ValueError):
                    render_social_game(mode, "Player One")
                result = render_social_game(mode, "Player One", "Player Two")
                self.assertIn("Player One", result)
                self.assertIn("Player Two", result)

    def test_unknown_social_mode_is_rejected(self):
        with self.assertRaises(ValueError):
            render_social_game("not-a-game", "Player One", "Player Two")

if __name__ == "__main__":
    unittest.main()

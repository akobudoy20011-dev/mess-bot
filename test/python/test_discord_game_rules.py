import unittest
from discord_runtime.game_rules import blackjack_total, coinflip, eight_ball, guess_result, roll, spin_slots

class DiscordGameRulesTests(unittest.TestCase):
    def test_roll_validates_bounds_and_uses_injected_rng(self):
        self.assertEqual(roll(2, 8, lambda low, high: high), 8)
        with self.assertRaises(ValueError):
            roll(5, 5, lambda low, high: low)

    def test_coinflip_uses_binary_outcome(self):
        self.assertEqual(coinflip(lambda low, high: 0), "heads")
        self.assertEqual(coinflip(lambda low, high: 1), "tails")

    def test_guess_result_is_directional(self):
        self.assertEqual(guess_result(7, 7), "correct")
        self.assertEqual(guess_result(7, 4), "higher")
        self.assertEqual(guess_result(7, 9), "lower")

    def test_eight_ball_returns_a_valid_answer(self):
        self.assertTrue(eight_ball(lambda low, high: low))

    def test_slots_pay_triples_and_pairs(self):
        self.assertEqual(spin_slots(lambda low, high: 0), ("🍒", "🍒", "🍒", 5))
        values = iter((0, 0, 1))
        self.assertEqual(spin_slots(lambda low, high: next(values)), ("🍒", "🍒", "🍋", 2))

    def test_blackjack_soft_aces_and_validation(self):
        self.assertEqual(blackjack_total([11, 11, 9]), 21)
        self.assertEqual(blackjack_total([10, 7]), 17)
        with self.assertRaises(ValueError):
            blackjack_total([12])

if __name__ == "__main__":
    unittest.main()

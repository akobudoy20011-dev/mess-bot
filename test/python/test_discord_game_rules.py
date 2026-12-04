import unittest
from discord_runtime.game_rules import (
    EXAM_QUESTIONS, RIDDLES, TRIVIA_QUESTIONS, blackjack_total, coinflip,
    eight_ball, evaluate_slots, guess_result, make_slots_grid, reward_for_game,
    resolve_roll, roll, rps_match, rps_round, score_band, stable_score, winning_tax,
)

class DiscordGameRulesTests(unittest.TestCase):
    def test_roll_validates_bounds_and_uses_injected_rng(self):
        self.assertEqual(roll(2, 8, lambda low, high: high), 8)
        with self.assertRaises(ValueError):
            roll(5, 5, lambda low, high: low)

    def test_messenger_roll_tiers_and_payouts(self):
        safe = resolve_roll(100, "safe", 100, lambda low, high: high)
        normal = resolve_roll(100, "normal", 100, lambda low, high: high)
        risky = resolve_roll(100, "risky", 100, lambda low, high: high)
        self.assertEqual((safe["threshold"], safe["payout"]), (40, 150))
        self.assertEqual((normal["threshold"], normal["payout"]), (55, 200))
        self.assertEqual((risky["threshold"], risky["payout"]), (75, 400))
        with self.assertRaises(ValueError):
            resolve_roll(100, "unsafe", 100)

    def test_coinflip_uses_binary_outcome(self):
        self.assertEqual(coinflip(lambda low, high: 0), "heads")
        self.assertEqual(coinflip(lambda low, high: 1), "tails")

    def test_guess_result_is_directional(self):
        self.assertEqual(guess_result(7, 7), "correct")
        self.assertEqual(guess_result(7, 4), "higher")
        self.assertEqual(guess_result(7, 9), "lower")

    def test_eight_ball_returns_a_valid_answer(self):
        self.assertTrue(eight_ball(lambda low, high: low))

    def test_slots_use_five_paylines_and_only_pay_triples(self):
        grid = [
            ["🍒", "🍒", "🍒"],
            ["🍋", "⭐", "🍋"],
            ["🍊", "🍉", "💎"],
        ]
        result = evaluate_slots(grid)
        self.assertTrue(result["won"])
        self.assertEqual(result["multiplier"], 2)
        pair_only = [
            ["🍒", "🍒", "🍋"],
            ["🍋", "⭐", "🍋"],
            ["🍊", "🍉", "💎"],
        ]
        self.assertFalse(evaluate_slots(pair_only)["won"])
        self.assertEqual(len(make_slots_grid(lambda low, high: low)), 3)

    def test_blackjack_soft_aces_and_validation(self):
        self.assertEqual(blackjack_total(["A♠", "A♥", "9♦"]), 21)
        self.assertEqual(blackjack_total(["10♠", "7♥"]), 17)
        with self.assertRaises(ValueError):
            blackjack_total(["not-a-card"])

    def test_rps_best_of_three_and_reward_contract(self):
        values = iter((2, 2))
        match = rps_match("rock", lambda low, high: next(values))
        self.assertEqual(len(match["rounds"]), 2)
        self.assertTrue(match["won"])
        self.assertEqual(reward_for_game("trivia", True), {"xp_delta": 50, "gross_coins": 150})
        self.assertEqual(reward_for_game("trivia", False), {"xp_delta": -25, "gross_coins": 0})

    def test_full_messenger_question_banks_are_loaded(self):
        self.assertGreaterEqual(len(TRIVIA_QUESTIONS), 1400)
        self.assertGreaterEqual(len(RIDDLES), 700)
        self.assertEqual(len(EXAM_QUESTIONS), 200)

    def test_tax_matches_messenger_cap(self):
        self.assertEqual(winning_tax(1000), 100)
        self.assertEqual(winning_tax(50_000_000), 1_000_000)

    def test_social_scores_are_stable_and_banded(self):
        self.assertEqual(stable_score("rizz", "User"), stable_score("rizz", " user "))
        self.assertIn(score_band(100), {"LEGENDARY", "ELITE", "SOLID", "QUESTIONABLE", "COOKED"})

if __name__ == "__main__":
    unittest.main()

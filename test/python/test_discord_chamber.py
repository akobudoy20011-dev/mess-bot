import unittest

from discord_runtime.chamber import cashout_offer, elimination_weights

class DiscordChamberRuleTests(unittest.TestCase):
    def test_elimination_weights_give_larger_wagers_lower_elimination_weight(self):
        self.assertEqual(elimination_weights([100_000, 200_000]), [200_000, 100_000])

    def test_elimination_weights_reject_invalid_lobbies(self):
        with self.assertRaises(ValueError):
            elimination_weights([100_000])
        with self.assertRaises(ValueError):
            elimination_weights([100_000, 0])

    def test_cashout_is_a_fraction_of_fair_share_not_whole_pot(self):
        # 100k of a 300k alive wager pool owns one third of a 900k pot.
        # Round one offers 25% of that 300k fair share = 75k.
        self.assertEqual(cashout_offer(900_000, 100_000, [100_000, 200_000], 1), 75_000)

    def test_cashout_percent_increases_and_caps_at_eighty_percent(self):
        wagers = [100_000, 100_000]
        self.assertEqual(cashout_offer(1_000_000, 100_000, wagers, 1), 125_000)
        self.assertEqual(cashout_offer(1_000_000, 100_000, wagers, 4), 400_000)
        self.assertEqual(cashout_offer(1_000_000, 100_000, wagers, 20), 400_000)

if __name__ == "__main__":
    unittest.main()

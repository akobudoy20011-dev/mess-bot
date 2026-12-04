"""Cross-language RPS parity tests against the shared JSON golden vectors."""

import json
import pathlib
import unittest

from eclipse_rps import normalize_choice, resolve_rps


ROOT = pathlib.Path(__file__).resolve().parents[2]
VECTORS = ROOT / "shared" / "game-rules" / "rps-v1.json"


class SharedRpsParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.vectors = json.loads(VECTORS.read_text(encoding="utf-8"))

    def test_all_golden_vectors(self):
        self.assertEqual(self.vectors["schemaVersion"], 1)
        self.assertEqual(self.vectors["gameId"], "rps")
        for vector in self.vectors["outcomes"]:
            with self.subTest(player=vector["player"], opponent=vector["opponent"]):
                self.assertEqual(
                    resolve_rps(vector["player"], vector["opponent"]),
                    vector["result"],
                )

    def test_normalization(self):
        self.assertEqual(normalize_choice(" ROCK "), "rock")
        self.assertEqual(resolve_rps(" PAPER ", "rock"), "win")

    def test_invalid_choices_are_rejected(self):
        with self.assertRaises(ValueError):
            resolve_rps("lizard", "rock")
        with self.assertRaises(TypeError):
            resolve_rps(None, "rock")


if __name__ == "__main__":
    unittest.main()

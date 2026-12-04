"""Platform-neutral Rock Paper Scissors rules matching the ECLIPSE golden vectors."""

from __future__ import annotations

CHOICES = frozenset(("rock", "paper", "scissors"))
_WINS_AGAINST = {
    "rock": "scissors",
    "paper": "rock",
    "scissors": "paper",
}


def normalize_choice(value: object) -> str:
    """Normalize a choice and reject values outside the shared contract."""
    if not isinstance(value, str):
        raise TypeError("choice must be rock, paper, or scissors")
    choice = value.strip().lower()
    if choice not in CHOICES:
        raise ValueError("choice must be rock, paper, or scissors")
    return choice


def resolve_rps(player_choice: object, opponent_choice: object) -> str:
    """Return 'win', 'loss', or 'tie' using the version-1 ECLIPSE rules."""
    player = normalize_choice(player_choice)
    opponent = normalize_choice(opponent_choice)
    if player == opponent:
        return "tie"
    return "win" if _WINS_AGAINST[player] == opponent else "loss"

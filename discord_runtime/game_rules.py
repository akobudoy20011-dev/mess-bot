"""Pure Discord game rules; no network, database, or Discord imports."""
from __future__ import annotations
import random
from typing import Callable

BALL_ANSWERS = (
    "It is certain.", "Without a doubt.", "You may rely on it.",
    "Signs point to yes.", "Most likely.", "Ask again later.",
    "Cannot predict now.", "Don't count on it.", "Very doubtful.",
)
SLOT_SYMBOLS = ("🍒", "🍋", "🍇", "🔔", "💎", "7️⃣")
TRIVIA_QUESTIONS = (
    ("What is the largest planet in our solar system?", ("Earth", "Jupiter", "Saturn", "Mars"), 1),
    ("How many sides does a hexagon have?", ("Five", "Six", "Seven", "Eight"), 1),
    ("Which ocean is the largest?", ("Atlantic", "Indian", "Arctic", "Pacific"), 3),
    ("What is the chemical symbol for gold?", ("Ag", "Au", "Fe", "Go"), 1),
    ("Which animal is the largest mammal?", ("Elephant", "Blue whale", "Giraffe", "Orca"), 1),
)

def roll(minimum: int = 1, maximum: int = 100, rng: Callable[[int, int], int] = random.randint) -> int:
    if isinstance(minimum, bool) or isinstance(maximum, bool):
        raise ValueError("bounds must be integers")
    if not isinstance(minimum, int) or not isinstance(maximum, int):
        raise ValueError("bounds must be integers")
    if minimum >= maximum or maximum - minimum > 1_000_000:
        raise ValueError("maximum must be greater than minimum and the range cannot exceed 1,000,000")
    return rng(minimum, maximum)

def coinflip(rng: Callable[[int, int], int] = random.randint) -> str:
    return "heads" if rng(0, 1) == 0 else "tails"

def guess_result(secret: int, guess: int) -> str:
    if not all(isinstance(value, int) and not isinstance(value, bool) for value in (secret, guess)):
        raise ValueError("secret and guess must be integers")
    return "correct" if secret == guess else "higher" if guess < secret else "lower"

def eight_ball(rng: Callable[[int, int], int] = random.randint) -> str:
    return BALL_ANSWERS[rng(0, len(BALL_ANSWERS) - 1)]

def spin_slots(rng: Callable[[int, int], int] = random.randint) -> tuple[str, str, str, int]:
    symbols = tuple(SLOT_SYMBOLS[rng(0, len(SLOT_SYMBOLS) - 1)] for _ in range(3))
    multiplier = 5 if len(set(symbols)) == 1 else 2 if len(set(symbols)) == 2 else 0
    return symbols[0], symbols[1], symbols[2], multiplier

def blackjack_total(cards: list[int]) -> int:
    if not isinstance(cards, list) or any(
        isinstance(card, bool) or not isinstance(card, int) or card < 1 or card > 11
        for card in cards
    ):
        raise ValueError("cards must be a list of values from 1 to 11")
    total = sum(cards)
    aces = cards.count(11)
    while total > 21 and aces:
        total -= 10
        aces -= 1
    return total

def choose_trivia(rng: Callable[[int, int], int] = random.randint):
    return TRIVIA_QUESTIONS[rng(0, len(TRIVIA_QUESTIONS) - 1)]

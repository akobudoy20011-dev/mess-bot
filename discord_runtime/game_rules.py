"""Platform-neutral rules and rewards mirrored from the Messenger game engine."""
from __future__ import annotations

import hashlib
import json
import random
import unicodedata
from pathlib import Path
from typing import Callable

WIN_TAX_RATE = 0.10
MAX_WIN_TAX = 1_000_000
MAX_BET = 10_000_000

GAME_XP = {
    "rps": 40, "roll": 30, "guess": 50, "coinflip": 35, "slots": 45,
    "blackjack": 60, "trivia": 50, "math": 50, "riddle": 50,
    "8ball": 10, "exam": 100,
}
GAME_COINS = {
    "rps": 100, "roll": 75, "guess": 150, "coinflip": 100, "slots": 125,
    "blackjack": 175, "trivia": 150, "math": 175, "riddle": 150,
    "8ball": 300, "exam": 250,
}
ROLL_TIERS = {
    "safe": {"fraction": 0.40, "multiplier": 1.5, "label": "SAFE"},
    "normal": {"fraction": 0.55, "multiplier": 2.0, "label": "BALANCED"},
    "risky": {"fraction": 0.75, "multiplier": 4.0, "label": "RISKY"},
}
SLOT_SYMBOLS = (
    {"symbol": "🍒", "weight": 34, "triple": 2},
    {"symbol": "🍋", "weight": 27, "triple": 3},
    {"symbol": "🍊", "weight": 19, "triple": 4},
    {"symbol": "🍉", "weight": 11, "triple": 5},
    {"symbol": "⭐", "weight": 7, "triple": 8},
    {"symbol": "💎", "weight": 2, "triple": 13},
)
PAYLINES = (
    ((0, 0), (0, 1), (0, 2)),
    ((1, 0), (1, 1), (1, 2)),
    ((2, 0), (2, 1), (2, 2)),
    ((0, 0), (1, 1), (2, 2)),
    ((2, 0), (1, 1), (0, 2)),
)
WORK_JOBS = (
    ("Software Developer", 100, 300, 25),
    ("Graphic Designer", 90, 260, 22),
    ("Bartender", 70, 220, 18),
    ("Freelancer", 120, 350, 30),
    ("Delivery Rider", 60, 180, 15),
    ("Musician", 80, 280, 20),
    ("Detective", 110, 320, 27),
    ("Chef", 90, 250, 21),
)
BALL_ANSWERS = (
    "It is certain.", "It is decidedly so.", "Without a doubt.",
    "Yes definitely.", "You may rely on it.", "As I see it, yes.",
    "Most likely.", "Outlook good.", "Yes.", "Signs point to yes.",
    "Reply hazy, try again.", "Ask again later.", "Better not tell you now.",
    "Cannot predict now.", "Concentrate and ask again.", "Don't count on it.",
    "My reply is no.", "My sources say no.", "Outlook not so good.", "Very doubtful.",
)
DATA_DIR = Path(__file__).resolve().parent / "data"

def _load_bank(filename: str) -> list:
    path = DATA_DIR / filename
    try:
        with path.open("r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, list) else []
    except (OSError, json.JSONDecodeError):
        return []

TRIVIA_QUESTIONS = tuple(
    (str(item.get("q", item.get("question", ""))),
     tuple(str(option) for option in item.get("options", [])),
     int(item.get("answer", 0)))
    for item in _load_bank("trivia.json")
    if isinstance(item, dict) and len(item.get("options", [])) >= 4
)
RIDDLES = tuple(
    (str(item.get("question", item.get("q", ""))),
     tuple(str(answer) for answer in (item.get("answers", []) if isinstance(item.get("answers", []), list) else [item.get("answers")])))
    for item in _load_bank("riddles.json")
    if isinstance(item, dict) and item.get("question") and item.get("answers")
)
EXAM_QUESTIONS = tuple(
    (str(item.get("id", "")), str(item.get("q", "")),
     tuple(str(option) for option in item.get("options", [])),
     int(item.get("answer", 0)), str(item.get("subject", "General")),
     str(item.get("difficulty", "Intermediate")))
    for item in _load_bank("exam.json")
    if isinstance(item, dict) and len(item.get("options", [])) >= 4
)

def reward_for_game(game: str, won: bool) -> dict:
    xp = GAME_XP.get(game, 25)
    xp_delta = xp if won else -(xp // 2)
    return {"xp_delta": xp_delta, "gross_coins": GAME_COINS.get(game, 50) if won else 0}

def winning_tax(gross: int) -> int:
    return min(max(0, int(gross)) // 10, MAX_WIN_TAX)

def rps_round(player: str, opponent: str) -> str:
    valid = {"rock", "paper", "scissors"}
    if player not in valid or opponent not in valid:
        raise ValueError("choice must be rock, paper, or scissors")
    if player == opponent:
        return "tie"
    return "win" if (player, opponent) in {
        ("rock", "scissors"), ("paper", "rock"), ("scissors", "paper")
    } else "loss"

def rps_match(
    player: str,
    rng: Callable[[int, int], int] = random.randint,
    resolver: Callable[[str, str], str] = rps_round,
) -> dict:
    choices = ("rock", "paper", "scissors")
    rounds = []
    player_wins = opponent_wins = 0
    while player_wins < 2 and opponent_wins < 2 and len(rounds) < 3:
        opponent = choices[rng(0, 2)]
        outcome = resolver(player, opponent)
        player_wins += outcome == "win"
        opponent_wins += outcome == "loss"
        rounds.append({"opponent": opponent, "outcome": outcome})
    return {"rounds": rounds, "player_wins": player_wins, "opponent_wins": opponent_wins,
            "won": player_wins > opponent_wins, "lost": opponent_wins > player_wins}

def roll(minimum: int = 1, maximum: int = 100, rng: Callable[[int, int], int] = random.randint) -> int:
    if isinstance(minimum, bool) or isinstance(maximum, bool) or not isinstance(minimum, int) or not isinstance(maximum, int):
        raise ValueError("bounds must be integers")
    if minimum >= maximum or maximum - minimum > 1_000_000:
        raise ValueError("maximum must be greater than minimum and range cannot exceed 1,000,000")
    return rng(minimum, maximum)

def resolve_roll(sides: int, tier: str, wager: int, rng: Callable[[int, int], int] = random.randint) -> dict:
    if isinstance(sides, bool) or not isinstance(sides, int) or not 2 <= sides <= 1000:
        raise ValueError("die sides must be between 2 and 1000")
    if tier not in ROLL_TIERS:
        raise ValueError("tier must be safe, normal, or risky")
    if isinstance(wager, bool) or not isinstance(wager, int) or not 1 <= wager <= MAX_BET:
        raise ValueError("wager must be between 1 and 10,000,000")
    config = ROLL_TIERS[tier]
    threshold = int(sides * config["fraction"])
    result = rng(1, sides)
    won = result >= threshold
    payout = int(wager * config["multiplier"]) if won else 0
    return {"result": result, "threshold": threshold, "won": won, "payout": payout, "tier": tier}

def coinflip(rng: Callable[[int, int], int] = random.randint) -> str:
    return "heads" if rng(0, 1) == 0 else "tails"

def guess_result(secret: int, guess: int) -> str:
    if not all(isinstance(value, int) and not isinstance(value, bool) for value in (secret, guess)):
        raise ValueError("secret and guess must be integers")
    return "correct" if secret == guess else "higher" if guess < secret else "lower"

def eight_ball(rng: Callable[[int, int], int] = random.randint) -> str:
    return BALL_ANSWERS[rng(0, len(BALL_ANSWERS) - 1)]

def weighted_symbol(rng: Callable[[int, int], int] = random.randint) -> str:
    roll_value = rng(1, sum(item["weight"] for item in SLOT_SYMBOLS))
    for item in SLOT_SYMBOLS:
        roll_value -= item["weight"]
        if roll_value <= 0:
            return item["symbol"]
    return SLOT_SYMBOLS[0]["symbol"]

def make_slots_grid(rng: Callable[[int, int], int] = random.randint) -> list[list[str]]:
    return [[weighted_symbol(rng) for _ in range(3)] for _ in range(3)]

def evaluate_slots(grid: list[list[str]]) -> dict:
    if len(grid) != 3 or any(len(row) != 3 for row in grid):
        raise ValueError("slots grid must be 3x3")
    configs = {item["symbol"]: item["triple"] for item in SLOT_SYMBOLS}
    wins = []
    for line in PAYLINES:
        symbols = [grid[row][col] for row, col in line]
        if symbols[0] == symbols[1] == symbols[2]:
            wins.append({"symbol": symbols[0], "multiplier": configs[symbols[0]]})
    return {"won": bool(wins), "multiplier": sum(item["multiplier"] for item in wins), "wins": wins}

def create_deck(rng: random.Random | None = None) -> list[str]:
    deck = [f"{rank}{suit}" for suit in ("♠", "♥", "♦", "♣")
            for rank in ("2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A")]
    (rng or random).shuffle(deck)
    return deck

def card_value(card: str) -> int:
    rank = card.rstrip("♠♥♦♣")
    return 11 if rank == "A" else 10 if rank in {"J", "Q", "K"} else int(rank)

def blackjack_total(cards: list[str]) -> int:
    if not isinstance(cards, list):
        raise ValueError("cards must be a list")
    values = [card_value(card) for card in cards]
    total = sum(values)
    aces = sum(card.startswith("A") for card in cards)
    while total > 21 and aces:
        total -= 10
        aces -= 1
    return total

def blackjack_outcome(player: list[str], dealer: list[str]) -> str:
    p, d = blackjack_total(player), blackjack_total(dealer)
    if p > 21:
        return "loss"
    if d > 21 or p > d:
        return "win"
    if p == d:
        return "draw"
    return "loss"

def normalize_answer(value: str) -> str:
    import re
    text = unicodedata.normalize("NFKC", str(value or "")).strip().lower()
    text = re.sub(r"^(?:the\s+)?answer\s*(?:is|:)?\s*", "", text)
    text = re.sub(r"[.!?,;:]+$", "", text)
    return re.sub(r"\s+", " ", text)


def stable_score(kind: str, target: str) -> int:
    digest = hashlib.sha256(f"{kind}:{target.strip().lower()}".encode()).digest()
    return int.from_bytes(digest[:4], "big") % 101

def score_band(score: int) -> str:
    if score >= 90: return "LEGENDARY"
    if score >= 75: return "ELITE"
    if score >= 55: return "SOLID"
    if score >= 30: return "QUESTIONABLE"
    return "COOKED"

def choose_trivia(rng: Callable[[int, int], int] = random.randint):
    return TRIVIA_QUESTIONS[rng(0, len(TRIVIA_QUESTIONS) - 1)]

def choose_riddle(rng: Callable[[int, int], int] = random.randint):
    return RIDDLES[rng(0, len(RIDDLES) - 1)]

def choose_exam(rng: Callable[[int, int], int] = random.randint):
    return EXAM_QUESTIONS[rng(0, len(EXAM_QUESTIONS) - 1)]

def choose_work(rng: Callable[[int, int], int] = random.randint):
    return WORK_JOBS[rng(0, len(WORK_JOBS) - 1)]

def blackjack_deal(rng: random.Random | None = None) -> tuple[list[str], list[str], list[str]]:
    deck = create_deck(rng)
    return [deck.pop(), deck.pop()], [deck.pop(), deck.pop()], deck

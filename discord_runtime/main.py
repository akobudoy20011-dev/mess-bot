"""Managed ECLIPSE Discord runtime with Messenger-aligned game interactions."""
from __future__ import annotations

import asyncio
import json
import os
import random
import signal
import sys
import time
from pathlib import Path

import discord
from discord import app_commands
from discord.ext import commands

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "shared" / "game-rules" / "python"))

from eclipse_rps import resolve_rps
from discord_runtime.chamber import DiscordChamberManager
from discord_runtime.game_rules import (
    BALL_ANSWERS, EXAM_QUESTIONS, GAME_COINS, GAME_XP, MAX_BET,
    blackjack_deal, blackjack_total, blackjack_outcome, choose_riddle,
    choose_trivia, choose_work, coinflip, eight_ball, evaluate_slots,
    guess_result, make_slots_grid, normalize_answer, reward_for_game,
    resolve_roll, rps_match, score_band, stable_score, winning_tax,
)

EVENT_PREFIX = "ECLIPSE_DISCORD_EVENT "
ACTIVE_SESSIONS: set[tuple[str, str]] = set()


def emit(kind: str, **payload) -> None:
    print(EVENT_PREFIX + json.dumps({"type": kind, **payload}), flush=True)


def scope_for(interaction: discord.Interaction) -> str:
    return str(interaction.guild_id or ("dm:" + str(interaction.channel_id)))


def session_key(interaction: discord.Interaction) -> tuple[str, str]:
    return scope_for(interaction), str(interaction.user.id)


def format_coins(value: int) -> str:
    return f"{int(value):,}"


def profile_line(result: dict) -> str:
    return f"♡ {format_coins(result['balance'])} coins   ·   ✧ {format_coins(result['xp'])} XP"


def reward_result(game: str, won: bool) -> dict:
    return reward_for_game(game, won)


async def settle_game(
    interaction: discord.Interaction, game: str, won: bool,
    *, wager: int = 0, gross_payout: int | None = None, xp_delta: int | None = None,
) -> dict:
    reward = reward_result(game, won)
    return await bot.store.settle_game(
        scope_for(interaction), str(interaction.user.id),
        wager=wager, gross_payout=reward["gross_coins"] if gross_payout is None else gross_payout,
        xp_delta=reward["xp_delta"] if xp_delta is None else xp_delta,
        won=won,
    )


class SessionView(discord.ui.View):
    def __init__(self, owner_id: int, scope_id: str, timeout: float = 300):
        super().__init__(timeout=timeout)
        self.owner_id = str(owner_id)
        self.scope_id = str(scope_id)
        self.key = (self.scope_id, self.owner_id)
        self.closed = False

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if str(interaction.user.id) != self.owner_id:
            await interaction.response.send_message(
                "This game belongs to another player.", ephemeral=True
            )
            return False
        if scope_for(interaction) != self.scope_id:
            await interaction.response.send_message(
                "This game belongs to another server or channel.", ephemeral=True
            )
            return False
        return True

    def release(self) -> None:
        self.closed = True
        ACTIVE_SESSIONS.discard(self.key)
        self.stop()

    async def on_timeout(self) -> None:
        ACTIVE_SESSIONS.discard(self.key)


class ClaimGambleView(SessionView):
    def __init__(self, owner_id: int, scope_id: str, amount: int, source: str):
        super().__init__(owner_id, scope_id, timeout=300)
        self.amount = amount
        self.source = source

    @discord.ui.button(label="Keep it safe", style=discord.ButtonStyle.success)
    async def keep(self, interaction: discord.Interaction, button: discord.ui.Button):
        self.release()
        await interaction.response.edit_message(
            content=f"♡ Kept safely. {format_coins(self.amount)} coins stay in your wallet.",
            view=None,
        )

    @discord.ui.button(label="Gamble 50/50", style=discord.ButtonStyle.danger)
    async def gamble(self, interaction: discord.Interaction, button: discord.ui.Button):
        won = random.randint(0, 1) == 0
        try:
            result = await bot.store.resolve_claim_gamble(
                self.scope_id, self.owner_id, self.amount, won
            )
        except ValueError as error:
            self.release()
            await interaction.response.edit_message(content=str(error), view=None)
            return
        self.release()
        if won:
            text = (
                f"♡ YOU GOT IT ♡\nPayout: +{format_coins(result['net_payout'])} coins\n"
                f"Tax: {format_coins(result['tax'])}\n{profile_line(result)}"
            )
        else:
            text = (
                f"୨୧ NOT THIS TIME\nLost: -{format_coins(self.amount)} coins\n"
                f"Protection: +{format_coins(result['protection'])}\n"
                f"Balance: {format_coins(result['balance'])} coins"
            )
        await interaction.response.edit_message(content=text, view=None)


class ChoiceAnswerView(SessionView):
    def __init__(self, owner_id: int, scope_id: str, game: str, prompt: str,
                 options: tuple[str, ...], correct_index: int):
        super().__init__(owner_id, scope_id, timeout=300)
        self.game = game
        self.prompt = prompt
        self.options = options
        self.correct_index = correct_index
        for index, option in enumerate(options):
            button = discord.ui.Button(
                label=f"{chr(65 + index)} · {option[:70]}",
                style=discord.ButtonStyle.secondary,
                row=index // 2,
            )
            button.callback = self._make_callback(index)
            self.add_item(button)

    def _make_callback(self, selected: int):
        async def callback(interaction: discord.Interaction):
            won = selected == self.correct_index
            result = await settle_game(interaction, self.game, won)
            self.release()
            text = (
                f"{'♡ CORRECT' if won else '୨୧ NOT QUITE'}\n"
                f"Answer: {self.options[self.correct_index]}\n"
                f"XP: {result['xp']:,} · Coins: {result['balance']:,}\n"
                f"{profile_line(result)}"
            )
            await interaction.response.edit_message(content=text, view=None)
        return callback


class AnswerModal(discord.ui.Modal):
    def __init__(self, view: "TextAnswerView", title: str, label: str):
        super().__init__(title=title)
        self.game_view = view
        self.answer = discord.ui.TextInput(
            label=label, placeholder="Type your answer", max_length=120
        )
        self.add_item(self.answer)

    async def on_submit(self, interaction: discord.Interaction) -> None:
        await self.game_view.resolve_text(interaction, str(self.answer.value))


class TextAnswerView(SessionView):
    def __init__(self, owner_id: int, scope_id: str, game: str,
                 prompt: str, accepted_answers: tuple[str, ...] | None = None,
                 numeric_answer: int | None = None):
        super().__init__(owner_id, scope_id, timeout=300)
        self.game = game
        self.prompt = prompt
        self.accepted_answers = tuple(normalize_answer(x) for x in (accepted_answers or ()))
        self.numeric_answer = numeric_answer

    @discord.ui.button(label="Submit answer", style=discord.ButtonStyle.primary)
    async def answer_button(self, interaction: discord.Interaction, button: discord.ui.Button):
        label = "Enter your answer"
        await interaction.response.send_modal(AnswerModal(self, self.game.upper(), label))

    async def resolve_text(self, interaction: discord.Interaction, answer: str):
        if self.numeric_answer is not None:
            try:
                parsed = int(answer.strip())
            except ValueError:
                parsed = None
            won = parsed == self.numeric_answer
            reveal = f"Your answer: {parsed if parsed is not None else 'invalid'} · Correct: {self.numeric_answer}"
        else:
            won = normalize_answer(answer) in self.accepted_answers
            reveal = "Your answer was accepted." if won else "That answer was not accepted."
        result = await settle_game(interaction, self.game, won)
        self.release()
        await interaction.response.send_message(
            f"{'♡ CORRECT' if won else '୨୧ NOT QUITE'}\n{reveal}\n"
            f"{profile_line(result)}", ephemeral=True,
        )


class LadderView(SessionView):
    def __init__(self, owner_id: int, scope_id: str, wager_id: str,
                 pending: int, game: str, max_doubles: int):
        super().__init__(owner_id, scope_id, timeout=300)
        self.wager_id = wager_id
        self.pending = pending
        self.game = game
        self.doubles = 0
        self.max_doubles = max_doubles

    @discord.ui.button(label="Cash out", style=discord.ButtonStyle.success)
    async def cashout(self, interaction: discord.Interaction, button: discord.ui.Button):
        result = await bot.store.settle_reserved_wager(
            self.wager_id, gross_payout=self.pending,
            xp_delta=GAME_XP[self.game], won=True,
        )
        self.release()
        await interaction.response.edit_message(
            content=f"♡ BANKED ♡\n+{format_coins(result['net_payout'])} coins secured\n"
                    f"Tax: {format_coins(result['tax'])}\n{profile_line(result)}",
            view=None,
        )

    @discord.ui.button(label="Double down · 50/50", style=discord.ButtonStyle.danger)
    async def double_down(self, interaction: discord.Interaction, button: discord.ui.Button):
        if self.doubles >= self.max_doubles:
            await interaction.response.send_message("Maximum ladder reached. Cash out now.", ephemeral=True)
            return
        if random.randint(0, 1) != 0:
            result = await bot.store.settle_reserved_wager(
                self.wager_id, gross_payout=0, xp_delta=0, won=False
            )
            self.release()
            await interaction.response.edit_message(
                content=f"୨୧ THE STREAK BREAKS\nPending payout forfeited.\n"
                        f"Protection: {format_coins(result['protection'])}\n{profile_line(result)}",
                view=None,
            )
            return
        self.pending *= 2
        self.doubles += 1
        if self.doubles >= self.max_doubles:
            for item in self.children:
                if isinstance(item, discord.ui.Button) and item.label.startswith("Double"):
                    item.disabled = True
        await interaction.response.edit_message(
            content=f"♡ DOUBLED ♡\nPending: {format_coins(self.pending)} coins\n"
                    f"Ladder: {self.doubles}/{self.max_doubles}\nCash out or risk another 50/50.",
            view=self,
        )

    async def on_timeout(self):
        if self.closed:
            return
        try:
            await bot.store.settle_reserved_wager(
                self.wager_id, gross_payout=0, xp_delta=0, won=False
            )
        except Exception as error:
            emit("wager_timeout_settlement_failed", error_type=type(error).__name__)
        await super().on_timeout()


class GuessView(SessionView):
    def __init__(self, owner_id: int, scope_id: str, minimum: int, maximum: int,
                 secret: int, wager_id: str | None, wager: int):
        super().__init__(owner_id, scope_id, timeout=300)
        self.minimum = minimum
        self.maximum = maximum
        self.secret = secret
        self.wager_id = wager_id
        self.wager = wager
        self.tries = 0
        self.doubled = False

    @discord.ui.button(label="Make a guess", style=discord.ButtonStyle.primary)
    async def make_guess(self, interaction: discord.Interaction, button: discord.ui.Button):
        await interaction.response.send_modal(AnswerModal(self, "NUMBER GUESS", f"Guess from {self.minimum} to {self.maximum}"))

    @discord.ui.button(label="Double down", style=discord.ButtonStyle.danger)
    async def double_down(self, interaction: discord.Interaction, button: discord.ui.Button):
        if not self.wager_id or self.doubled or self.tries >= 2:
            await interaction.response.send_message("Double down is no longer available.", ephemeral=True)
            return
        try:
            self.wager = await bot.store.increase_reserved_wager(self.wager_id, self.wager)
        except ValueError as error:
            await interaction.response.send_message(str(error), ephemeral=True)
            return
        self.doubled = True
        button.disabled = True
        await interaction.response.edit_message(
            content=f"♡ DOUBLED DOWN ♡\nWager: {self.wager:,}\nAttempts: {self.tries}/3\nMake your next guess.",
            view=self,
        )

    async def resolve_text(self, interaction: discord.Interaction, answer: str):
        try:
            guess = int(answer.strip())
        except ValueError:
            await interaction.response.send_message("Enter a whole number.", ephemeral=True)
            return
        self.tries += 1
        won = guess == self.secret
        terminal = won or self.tries >= 3
        if not terminal:
            direction = "higher" if guess < self.secret else "lower"
            await interaction.response.send_message(
                f"✧ Too {'low' if guess < self.secret else 'high'}. Go {direction}. "
                f"{3 - self.tries} attempt(s) left.", ephemeral=True,
            )
            return
        multiplier = (4, 2.5, 1.5)[self.tries - 1]
        gross = int(self.wager * multiplier) if won and self.wager_id else 0
        xp_delta = GAME_XP["guess"] if won else -(GAME_XP["guess"] // 2)
        if self.wager_id:
            result = await bot.store.settle_reserved_wager(
                self.wager_id, gross_payout=gross, xp_delta=xp_delta, won=won,
            )
        else:
            result = await settle_game(interaction, "guess", won, xp_delta=xp_delta)
        self.release()
        detail = (
            f"♡ Correct. You found {self.secret} in {self.tries} attempt(s)."
            if won else f"୨୧ The hidden number was {self.secret}."
        )
        payout = f"\nPayout: +{result['net_payout']:,} · Tax: {result['tax']:,}" if self.wager_id and won else (
            f"\nLost wager: {self.wager:,} · Protection: {result['protection']:,}" if self.wager_id else ""
        )
        await interaction.response.send_message(
            f"{'♡ YOU FOUND IT' if won else '୨୧ NOT THIS TIME'}\n{detail}{payout}\n{profile_line(result)}",
            ephemeral=True,
        )

    async def on_timeout(self):
        if self.closed:
            return
        if self.wager_id:
            try:
                await bot.store.settle_reserved_wager(
                    self.wager_id, gross_payout=0, xp_delta=0, won=False,
                )
            except Exception as error:
                emit("guess_timeout_settlement_failed", error_type=type(error).__name__)
        await super().on_timeout()


class BlackjackView(SessionView):
    def __init__(self, owner_id: int, scope_id: str, wager_id: str, bet: int,
                 player: list[str], dealer: list[str], deck: list[str]):
        super().__init__(owner_id, scope_id, timeout=300)
        self.wager_id = wager_id
        self.bet = bet
        self.player = player
        self.dealer = dealer
        self.deck = deck

    def render(self, reveal_dealer: bool = False) -> str:
        player_total = blackjack_total(self.player)
        dealer_cards = "  ".join(self.dealer) if reveal_dealer else f"{self.dealer[0]}  ▣"
        dealer_total = blackjack_total(self.dealer) if reveal_dealer else "?"
        return (
            f"♡ BLACKJACK ♡\nYour hand: {'  '.join(self.player)} · {player_total}\n"
            f"Dealer: {dealer_cards} · {dealer_total}\n"
            "Use Hit, Stand, or Double (one card only)."
        )

    async def finish(self, interaction: discord.Interaction, result: str, natural: bool = False):
        if self.closed:
            return
        self.closed = True
        if result == "win":
            multiplier = 2.5 if natural else 2
            settled = await bot.store.settle_reserved_wager(
                self.wager_id, gross_payout=int(self.bet * multiplier),
                xp_delta=GAME_XP["blackjack"], won=True,
            )
            title = "♡ BLACKJACK" if natural else "♡ YOU WIN"
            details = f"Payout: +{format_coins(settled['net_payout'])} · Tax: {format_coins(settled['tax'])}"
        elif result == "draw":
            settled = await bot.store.settle_reserved_wager(
                self.wager_id, refund=True, gross_payout=0, xp_delta=0, won=False,
            )
            title = "✧ PUSH · WAGER REFUNDED"
            details = f"Refunded: {format_coins(self.bet)}"
        else:
            settled = await bot.store.settle_reserved_wager(
                self.wager_id, gross_payout=0, xp_delta=-(GAME_XP["blackjack"] // 2), won=False,
            )
            title = "୨୧ DEALER WINS"
            details = f"Lost: {format_coins(self.bet)} · Protection: {format_coins(settled['protection'])}"
        self.release()
        await interaction.response.edit_message(
            content=f"{title}\nYour hand: {'  '.join(self.player)} · {blackjack_total(self.player)}\n"
                    f"Dealer: {'  '.join(self.dealer)} · {blackjack_total(self.dealer)}\n"
                    f"{details}\n{profile_line(settled)}",
            view=None,
        )

    async def draw(self, interaction: discord.Interaction):
        self.player.append(self.deck.pop())
        if blackjack_total(self.player) > 21:
            await self.finish(interaction, "loss")
        else:
            await interaction.response.edit_message(content=self.render(), view=self)

    @discord.ui.button(label="Hit", style=discord.ButtonStyle.primary)
    async def hit(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.draw(interaction)

    @discord.ui.button(label="Stand", style=discord.ButtonStyle.success)
    async def stand(self, interaction: discord.Interaction, button: discord.ui.Button):
        while blackjack_total(self.dealer) < 17 and self.deck:
            self.dealer.append(self.deck.pop())
        await self.finish(interaction, blackjack_outcome(self.player, self.dealer))

    @discord.ui.button(label="Double", style=discord.ButtonStyle.danger)
    async def double(self, interaction: discord.Interaction, button: discord.ui.Button):
        if len(self.player) != 2:
            await interaction.response.send_message("Double down is only available on your first two cards.", ephemeral=True)
            return
        try:
            self.bet = await bot.store.increase_reserved_wager(self.wager_id, self.bet)
        except ValueError as error:
            await interaction.response.send_message(str(error), ephemeral=True)
            return
        self.player.append(self.deck.pop())
        if blackjack_total(self.player) > 21:
            await self.finish(interaction, "loss")
            return
        while blackjack_total(self.dealer) < 17 and self.deck:
            self.dealer.append(self.deck.pop())
        await self.finish(interaction, blackjack_outcome(self.player, self.dealer))

    async def on_timeout(self):
        if self.closed:
            return
        try:
            await bot.store.settle_reserved_wager(
                self.wager_id, gross_payout=0,
                xp_delta=-(GAME_XP["blackjack"] // 2), won=False,
            )
        except Exception as error:
            emit("blackjack_timeout_settlement_failed", error_type=type(error).__name__)
        await super().on_timeout()


class ExamView(SessionView):
    def __init__(self, owner_id: int, scope_id: str, questions: list):
        super().__init__(owner_id, scope_id, timeout=900)
        self.questions = questions
        self.index = 0
        self.correct = 0
        self._install_buttons()

    def _install_buttons(self):
        self.clear_items()
        for index, option in enumerate(self.questions[self.index][1]):
            button = discord.ui.Button(label=f"{chr(65 + index)} · {option[:60]}", row=index // 2)
            button.callback = self._answer(index)
            self.add_item(button)

    def prompt(self) -> str:
        question, _options, _answer, subject = self.questions[self.index]
        return f"🎓 ECLIPSE EXAM · {self.index + 1}/{len(self.questions)}\n{subject}\n\n{question}"

    def _answer(self, selected: int):
        async def callback(interaction: discord.Interaction):
            if selected == self.questions[self.index][2]:
                self.correct += 1
            self.index += 1
            if self.index < len(self.questions):
                self._install_buttons()
                await interaction.response.edit_message(content=self.prompt(), view=self)
                return
            passed = self.correct >= 14
            result = await bot.store.settle_game(
                self.scope_id, self.owner_id, xp_delta=100 if passed else -50,
                gross_payout=250 if passed else 0, won=passed,
            )
            self.release()
            await interaction.response.edit_message(
                content=f"{'♡ EXAM PASSED' if passed else '୨୧ EXAM NOT PASSED'}\n"
                        f"Score: {self.correct}/20 · {self.correct * 5}%\n"
                        f"{'Reward: +250 coins · +100 XP' if passed else 'XP: -50'}\n{profile_line(result)}",
                view=None,
            )
        return callback

    async def on_timeout(self):
        await super().on_timeout()


class EclipseBot(commands.Bot):
    def __init__(self) -> None:
        super().__init__(command_prefix=commands.when_mentioned, intents=discord.Intents.none())
        self._heartbeat_task: asyncio.Task | None = None
        self.store = None
        self.chamber: DiscordChamberManager | None = None

    async def setup_hook(self) -> None:
        from discord_runtime.store import create_store
        self.store = await create_store(os.getenv("DATABASE_URL", ""))
        recovered = await self.store.recover_open_wagers()
        if recovered:
            emit("pending_wagers_refunded", count=recovered)
        self.chamber = DiscordChamberManager(self, self.store.pool, logger=__import__("logging").getLogger("eclipse.discord.chamber"))
        await self.chamber.initialize()
        guild_id = os.getenv("DISCORD_GUILD_ID", "").strip()
        if guild_id:
            guild = discord.Object(id=int(guild_id))
            self.tree.copy_global_to(guild=guild)
            synced = await self.tree.sync(guild=guild)
            emit("commands_synced", scope="guild", count=len(synced))
        else:
            synced = await self.tree.sync()
            emit("commands_synced", scope="global", count=len(synced))

    async def on_ready(self) -> None:
        emit("ready", user=str(self.user), user_id=str(self.user.id if self.user else ""))
        if self._heartbeat_task is None or self._heartbeat_task.done():
            self._heartbeat_task = asyncio.create_task(self._heartbeat())

    async def _heartbeat(self) -> None:
        while not self.is_closed():
            emit("heartbeat")
            await asyncio.sleep(10)

    async def close(self) -> None:
        if self._heartbeat_task:
            self._heartbeat_task.cancel()
            try:
                await self._heartbeat_task
            except asyncio.CancelledError:
                pass
            self._heartbeat_task = None
        try:
            if self.chamber is not None:
                await self.chamber.shutdown()
                self.chamber = None
            if self.store is not None:
                await self.store.close()
                self.store = None
        finally:
            await super().close()


bot = EclipseBot()


@bot.tree.command(name="games", description="Show the ECLIPSE games available on Discord")
async def games_command(interaction: discord.Interaction) -> None:
    await interaction.response.send_message(
        "♡ ECLIPSE GAME ROOM ♡\n"
        "/game rps · best-of-three Rock Paper Scissors\n"
        "/game roll · wagered SAFE / BALANCED / RISKY dice ladder\n"
        "/game coinflip · wagered heads/tails ladder\n"
        "/game guess · number challenge\n"
        "/game trivia · multiple-choice trivia\n"
        "/game blackjack · hit / stand / double\n"
        "/game slots · five-payline 3×3 reels\n"
        "/game math · quick calculation\n"
        "/game riddle · answer a riddle\n"
        "/game 8ball · Magic 8-Ball\n"
        "/game exam · 20-question examination\n"
        "/daily · daily reward · /work · hourly work shift\n"
        "/social · Social Chaos games",
        ephemeral=True,
    )


@bot.tree.command(name="balance", description="View your Discord ECLIPSE game profile")
async def balance_command(interaction: discord.Interaction) -> None:
    profile = await bot.store.get_profile(scope_for(interaction), str(interaction.user.id))
    await interaction.response.send_message(
        f"♡ ECLIPSE PROFILE ♡\nCoins: {profile['balance']:,}\nXP: {profile['xp']:,}\n"
        f"Games: {profile['games_played']:,} · Wins: {profile['wins']:,}\n"
        f"Daily streak: {profile['daily_streak']:,}",
        ephemeral=True,
    )


@bot.tree.command(name="game", description="Play an ECLIPSE Messenger game on Discord")
@app_commands.describe(
    mode="Choose a game", wager="Wager for roll, coinflip, blackjack, or slots",
    choice="RPS move or coin side", guess="Your number guess (1–10)",
    question="Your 8-Ball question", tier="Dice risk tier", sides="Dice sides (2–1000)",
)
@app_commands.choices(mode=[
    app_commands.Choice(name="Rock Paper Scissors", value="rps"),
    app_commands.Choice(name="Dice Roll", value="roll"),
    app_commands.Choice(name="Coin Flip", value="coinflip"),
    app_commands.Choice(name="Number Guess", value="guess"),
    app_commands.Choice(name="Trivia", value="trivia"),
    app_commands.Choice(name="Blackjack", value="blackjack"),
    app_commands.Choice(name="Slots", value="slots"),
    app_commands.Choice(name="Math Challenge", value="math"),
    app_commands.Choice(name="Riddle", value="riddle"),
    app_commands.Choice(name="Magic 8-Ball", value="8ball"),
    app_commands.Choice(name="Exam Challenge", value="exam"),
])
@app_commands.choices(choice=[
    app_commands.Choice(name="Rock", value="rock"),
    app_commands.Choice(name="Paper", value="paper"),
    app_commands.Choice(name="Scissors", value="scissors"),
    app_commands.Choice(name="Heads", value="heads"),
    app_commands.Choice(name="Tails", value="tails"),
])
@app_commands.choices(tier=[
    app_commands.Choice(name="Safe · 1.5x", value="safe"),
    app_commands.Choice(name="Balanced · 2x", value="normal"),
    app_commands.Choice(name="Risky · 4x", value="risky"),
])
async def game_command(
    interaction: discord.Interaction,
    mode: app_commands.Choice[str],
    wager: app_commands.Range[int, 1, MAX_BET] | None = None,
    choice: app_commands.Choice[str] | None = None,
    minimum: app_commands.Range[int, 1, 1_000_000] = 1,
    maximum: app_commands.Range[int, 2, 1_000_000] = 100,
    question: str | None = None,
    tier: app_commands.Choice[str] | None = None,
    sides: app_commands.Range[int, 2, 1000] = 100,
) -> None:
    game = mode.value
    key = session_key(interaction)
    if game in {"trivia", "math", "riddle", "blackjack", "exam"} and key in ACTIVE_SESSIONS:
        await interaction.response.send_message(
            "♡ You already have an ECLIPSE game open. Finish it first.", ephemeral=True
        )
        return

    if game == "rps":
        if choice is None or choice.value not in {"rock", "paper", "scissors"}:
            await interaction.response.send_message("Choose rock, paper, or scissors.", ephemeral=True)
            return
        match = rps_match(choice.value, resolver=resolve_rps)
        streak = await bot.store.update_rps_streak(scope_for(interaction), str(interaction.user.id), match["won"])
        multiplier = min(1 + streak * 0.1, 2.5) if match["won"] else 1
        gross = int(GAME_COINS["rps"] * multiplier) if match["won"] else 0
        xp_delta = GAME_XP["rps"] if match["won"] else -(GAME_XP["rps"] // 2) if match["lost"] else 0
        result = await settle_game(interaction, "rps", match["won"], gross_payout=gross, xp_delta=xp_delta)
        lines = [f"Round {i + 1}: {choice.value} vs {item['opponent']} · {item['outcome'].upper()}" for i, item in enumerate(match["rounds"])]
        title = "♡ VICTORY" if match["won"] else "୨୧ DEFEAT" if match["lost"] else "✧ DRAW"
        await interaction.response.send_message(
            f"୨୧ ECLIPSE RPS ୨୧\n{title}\n" + "\n".join(lines) +
            f"\nScore: {match['player_wins']}–{match['opponent_wins']}\nStreak: {streak}\n"
            f"XP: {xp_delta:+,} · Coins: +{result['net_payout']:,} · Tax: {result['tax']:,}\n{profile_line(result)}"
        )
        return

    if game == "roll":
        if wager is None:
            await interaction.response.send_message("Provide a wager from 1 to 10,000,000.", ephemeral=True)
            return
        tier_value = tier.value if tier else "normal"
        try:
            wager_id = await bot.store.reserve_wager(scope_for(interaction), str(interaction.user.id), wager, "roll")
            result = resolve_roll(sides, tier_value, wager)
        except ValueError as error:
            await interaction.response.send_message(str(error), ephemeral=True)
            return
        if not result["won"]:
            settled = await bot.store.settle_reserved_wager(
                wager_id, gross_payout=0, xp_delta=-(GAME_XP["roll"] // 2), won=False
            )
            await interaction.response.send_message(
                f"୨୧ LOW ROLL\nResult: {result['result']}/{sides} · High zone: {result['threshold']}+\n"
                f"Lost: {wager:,} · Protection: {settled['protection']:,}\n{profile_line(settled)}"
            )
            return
        view = LadderView(interaction.user.id, scope_for(interaction), wager_id, result["payout"], "roll", 3)
        ACTIVE_SESSIONS.add(key)
        await interaction.response.send_message(
            f"♡ HIGH ROLL ♡\nResult: {result['result']}/{sides} · Tier: {result['tier'].upper()}\n"
            f"Pending payout: {result['payout']:,}\nCash out or risk a 50/50 double-down (max 3).",
            view=view,
        )
        return

    if game == "coinflip":
        if wager is None or choice is None or choice.value not in {"heads", "tails"}:
            await interaction.response.send_message("Provide a wager and choose heads or tails.", ephemeral=True)
            return
        try:
            wager_id = await bot.store.reserve_wager(scope_for(interaction), str(interaction.user.id), wager, "coinflip")
        except ValueError as error:
            await interaction.response.send_message(str(error), ephemeral=True)
            return
        result = coinflip()
        if result != choice.value:
            settled = await bot.store.settle_reserved_wager(
                wager_id, gross_payout=0, xp_delta=-(GAME_XP["coinflip"] // 2), won=False
            )
            await interaction.response.send_message(
                f"୨୧ WRONG CALL\nYou chose {choice.value}; it landed on {result}.\n"
                f"Lost: {wager:,} · Protection: {settled['protection']:,}\n{profile_line(settled)}"
            )
            return
        view = LadderView(interaction.user.id, scope_for(interaction), wager_id, wager * 2, "coinflip", 5)
        ACTIVE_SESSIONS.add(key)
        await interaction.response.send_message(
            f"♡ CORRECT CALL ♡\nIt landed on {result}.\nPending payout: {wager * 2:,}\n"
            "Cash out or risk another 50/50 double-down (max 5).", view=view,
        )
        return

    if game == "guess":
        if minimum >= maximum:
            await interaction.response.send_message("Minimum must be lower than maximum.", ephemeral=True)
            return
        if maximum - minimum > 1_000_000:
            await interaction.response.send_message("The number range cannot exceed 1,000,000.", ephemeral=True)
            return
        wager_id = None
        if wager is not None:
            try:
                wager_id = await bot.store.reserve_wager(scope_for(interaction), str(interaction.user.id), wager, "guess")
            except ValueError as error:
                await interaction.response.send_message(str(error), ephemeral=True)
                return
        view = GuessView(
            interaction.user.id, scope_for(interaction), minimum, maximum,
            random.randint(minimum, maximum), wager_id, wager or 0,
        )
        ACTIVE_SESSIONS.add(key)
        await interaction.response.send_message(
            f"୨୧ A LITTLE GUESS ୨୧\nRange: {minimum}–{maximum}\n"
            + (f"Wager: {wager:,} · First try 4x, second 2.5x, third 1.5x. Double down before your final guess.\n" if wager else "Free game · three attempts.\n")
            + "Trust your intuition. You have three attempts.",
            view=view, ephemeral=True,
        )
        return

    if game == "trivia":
        prompt, options, answer = choose_trivia()
        view = ChoiceAnswerView(interaction.user.id, scope_for(interaction), "trivia", prompt, options, answer)
        ACTIVE_SESSIONS.add(key)
        await interaction.response.send_message(f"🧠 {prompt}", view=view, ephemeral=True)
        return

    if game == "blackjack":
        if wager is None:
            await interaction.response.send_message("Provide a blackjack wager.", ephemeral=True)
            return
        try:
            wager_id = await bot.store.reserve_wager(scope_for(interaction), str(interaction.user.id), wager, "blackjack")
        except ValueError as error:
            await interaction.response.send_message(str(error), ephemeral=True)
            return
        player, dealer, deck = blackjack_deal()
        view = BlackjackView(interaction.user.id, scope_for(interaction), wager_id, wager, player, dealer, deck)
        ACTIVE_SESSIONS.add(key)
        if blackjack_total(player) == 21:
            if blackjack_total(dealer) == 21:
                settled = await bot.store.settle_reserved_wager(wager_id, refund=True, won=False)
                view.release()
                await interaction.response.send_message(
                    f"✧ PUSH · WAGER REFUNDED\n{profile_line(settled)}"
                )
            else:
                settled = await bot.store.settle_reserved_wager(
                    wager_id, gross_payout=int(wager * 2.5), xp_delta=GAME_XP["blackjack"], won=True
                )
                view.release()
                await interaction.response.send_message(
                    f"♡ BLACKJACK · 3:2 PAYOUT\n+{settled['net_payout']:,} · Tax {settled['tax']:,}\n{profile_line(settled)}"
                )
            return
        await interaction.response.send_message(view.render(), view=view)
        return

    if game == "slots":
        if wager is None:
            await interaction.response.send_message("Provide a slots wager.", ephemeral=True)
            return
        try:
            wager_id = await bot.store.reserve_wager(scope_for(interaction), str(interaction.user.id), wager, "slots")
        except ValueError as error:
            await interaction.response.send_message(str(error), ephemeral=True)
            return
        grid = make_slots_grid()
        result = evaluate_slots(grid)
        gross = wager * result["multiplier"] if result["won"] else 0
        settled = await bot.store.settle_reserved_wager(
            wager_id, gross_payout=gross,
            xp_delta=GAME_XP["slots"] if result["won"] else -(GAME_XP["slots"] // 2),
            won=result["won"],
        )
        grid_text = "\n".join("  │  ".join(row) for row in grid)
        wins = ", ".join(f"{item['symbol']} ×{item['multiplier']}" for item in result["wins"]) or "No triple matches"
        await interaction.response.send_message(
            f"🎰 ECLIPSE SLOTS\nBet: {wager:,}\n{grid_text}\n{wins}\n"
            f"{'Payout' if result['won'] else 'Lost'}: {settled['net_payout'] if result['won'] else wager:,}\n"
            f"Tax: {settled['tax']:,} · Protection: {settled['protection']:,}\n{profile_line(settled)}"
        )
        return

    if game == "math":
        a, b = random.randint(1, 100), random.randint(1, 100)
        op = random.choice(("+", "-", "*"))
        answer = a + b if op == "+" else a - b if op == "-" else a * b
        view = TextAnswerView(interaction.user.id, scope_for(interaction), "math", f"{a} {op} {b}", numeric_answer=answer)
        ACTIVE_SESSIONS.add(key)
        await interaction.response.send_message(f"♡ QUICK MATH ♡\n{a} {op} {b}\nWhat is the answer?", view=view, ephemeral=True)
        return

    if game == "riddle":
        prompt, answers = choose_riddle()
        view = TextAnswerView(interaction.user.id, scope_for(interaction), "riddle", prompt, accepted_answers=answers)
        ACTIVE_SESSIONS.add(key)
        await interaction.response.send_message(f"୨୧ A LITTLE MYSTERY ୨୧\n{prompt}", view=view, ephemeral=True)
        return

    if game == "8ball":
        if not question:
            await interaction.response.send_message("Add a question (1–180 characters).", ephemeral=True)
            return
        result = await settle_game(interaction, "8ball", True)
        await interaction.response.send_message(f"🎱 {question}\n{eight_ball()}\n{profile_line(result)}")
        return

    if game == "exam":
        questions = random.sample(list(EXAM_QUESTIONS), 20)
        view = ExamView(interaction.user.id, scope_for(interaction), questions)
        ACTIVE_SESSIONS.add(key)
        await interaction.response.send_message(view.prompt(), view=view, ephemeral=True)
        return


@bot.tree.command(name="daily", description="Claim your daily ECLIPSE reward")
async def daily_command(interaction: discord.Interaction) -> None:
    now = int(time.time() * 1000)
    result = await bot.store.claim_daily(scope_for(interaction), str(interaction.user.id), now)
    if not result["claimed"]:
        hours, remainder = divmod(result["remaining_ms"], 3_600_000)
        minutes = remainder // 60_000
        await interaction.response.send_message(
            f"♡ You already claimed today's gift. Come back in {hours}h {minutes}m.", ephemeral=True
        )
        return
    view = ClaimGambleView(interaction.user.id, scope_for(interaction), result["reward"], "daily")
    await interaction.response.send_message(
        f"♡ DAILY REWARD ♡\nBase: +{result['base']:,}\nStreak bonus: +{result['bonus']:,}\n"
        f"Total: +{result['reward']:,} coins · +50 XP\nStreak: {result['streak']}\n"
        "Keep it safe or risk the full reward on a 50/50.",
        view=view,
    )


@bot.tree.command(name="work", description="Take an ECLIPSE work shift (one-hour cooldown)")
async def work_command(interaction: discord.Interaction) -> None:
    job, minimum, maximum, xp_reward = choose_work()
    earned = random.randint(minimum, maximum)
    result = await bot.store.claim_work(
        scope_for(interaction), str(interaction.user.id), int(time.time() * 1000),
        job, earned, xp_reward,
    )
    if not result["claimed"]:
        minutes = result["remaining_ms"] // 60_000
        seconds = (result["remaining_ms"] % 60_000) // 1000
        await interaction.response.send_message(
            f"♡ Your shift needs some rest. Come back in {minutes}m {seconds}s.", ephemeral=True
        )
        return
    view = ClaimGambleView(interaction.user.id, scope_for(interaction), earned, "work")
    await interaction.response.send_message(
        f"♡ YOU FOUND A SHIFT ♡\n{job}\nEarned: +{earned:,} coins · +{xp_reward} XP\n"
        "Keep your earnings or risk the full amount on a 50/50.",
        view=view,
    )


SOCIAL_PROFILES = {
    "rizz": ("RIZZ CHECK", "THE STRUGGLER", "APPRENTICE", "SMOOTH OPERATOR", "HEART THIEF", "CHARISMA RAID BOSS"),
    "simp": ("SIMP CHECK", "INDEPENDENT", "SOFT SPOT", "DEVOTED", "DOWN BAD", "CATASTROPHIC"),
    "clown": ("CLOWN CHECK", "CITIZEN", "ASSISTANT CLOWN", "CIRCUS REGULAR", "RINGMASTER", "CLOWN EMPEROR"),
    "aura": ("AURA CHECK", "DIMMED", "NOTICEABLE", "PRESENT", "MAIN CHARACTER", "EVENT BOSS"),
    "npc": ("NPC CHECK", "MAIN CHARACTER", "SIDE QUEST", "NPC", "QUEST GIVER", "FINAL QUEST"),
    "delulu": ("DELULU CHECK", "GROUNDED", "OPTIMIST", "HOPEFUL", "VISIONARY", "ARCHMAGE"),
    "menace": ("MENACE CHECK", "CITIZEN", "MISCHIEF", "SUSPECT", "THREAT", "FINAL BOSS"),
}


@bot.tree.command(name="social", description="Play ECLIPSE Social Chaos")
@app_commands.describe(mode="Social Chaos game", target="First player or name", other="Second player for pair games")
@app_commands.choices(mode=[
    app_commands.Choice(name="Rizz", value="rizz"),
    app_commands.Choice(name="Simp", value="simp"),
    app_commands.Choice(name="Clown", value="clown"),
    app_commands.Choice(name="Aura", value="aura"),
    app_commands.Choice(name="NPC", value="npc"),
    app_commands.Choice(name="Delulu", value="delulu"),
    app_commands.Choice(name="Menace", value="menace"),
    app_commands.Choice(name="Grass", value="grass"),
    app_commands.Choice(name="Bro", value="bro"),
    app_commands.Choice(name="Roast", value="roast"),
    app_commands.Choice(name="Compatibility", value="compat"),
    app_commands.Choice(name="Ship", value="ship"),
    app_commands.Choice(name="Battle", value="battle"),
])
async def social_command(
    interaction: discord.Interaction,
    mode: app_commands.Choice[str],
    target: str | None = None,
    other: str | None = None,
) -> None:
    kind = mode.value
    first = (target or interaction.user.display_name).strip()[:80]
    if kind in {"compat", "ship", "battle"}:
        if not other:
            await interaction.response.send_message("Provide a second name for this pair game.", ephemeral=True)
            return
        score = stable_score(kind, f"{first}|{other}")
        if kind == "ship":
            title = "♡ ECLIPSE SHIP CHECK ♡"
        elif kind == "battle":
            title = "⚔ ECLIPSE BATTLE ⚔"
        else:
            title = "୨୧ COMPATIBILITY CHECK ୨୧"
        await interaction.response.send_message(
            f"{title}\n{first} × {other}\nScore: {score}% · {score_band(score)}\n"
            f"{'A legendary duo.' if score >= 75 else 'The council has questions.'}"
        )
        return
    if kind in SOCIAL_PROFILES:
        score = stable_score(kind, first)
        bands = SOCIAL_PROFILES[kind]
        rank_index = min(4, score // 21)
        await interaction.response.send_message(
            f"╭────── ♡ ECLIPSE ──────╮\n{bands[0]}\n╰───────────────────────╯\n"
            f"Player: {first}\nRank: {bands[rank_index + 1]}\n"
            f"Score: {score}% · {score_band(score)}\n"
            f"{'▰' * round(score / 10)}{'▱' * (10 - round(score / 10))}"
        )
        return
    if kind == "grass":
        score = stable_score("grass", first)
        outside = 100 - score
        await interaction.response.send_message(
            f"🌱 TOUCH GRASS\n{first}\nGrass proximity: {outside}%\n"
            f"Outdoor readiness: {stable_score('outdoor', first)}%\n"
            f"{'Please go outside. Respectfully.' if score >= 70 else 'Grass contact is acceptable.'}"
        )
        return
    if kind == "bro":
        score = stable_score("bro", first)
        verdicts = ("bro is locked in.", "bro is cooked.", "bro has aura.", "bro should not be trusted with the aux.", "bro needs sleep.", "bro is suspicious.")
        await interaction.response.send_message(f"♡ BRO CHECK ♡\n{first}\n{verdicts[score % len(verdicts)]}\nScore: {score}%")
        return
    if kind == "roast":
        score = stable_score("roast", first)
        roasts = (
            "your Wi-Fi signal has more presence than you.",
            "you bring tutorial-level confidence to boss-level situations.",
            "even your autocorrect has stopped defending you.",
            "your aura filed for annual leave.",
            "your character build has one stat point and it is confidence.",
        )
        await interaction.response.send_message(f"🔥 ECLIPSE ROAST 🔥\n{first}\n{roasts[score % len(roasts)]}")
        return




def chamber_scope_for(interaction: discord.Interaction) -> str:
    return f"{scope_for(interaction)}:channel:{interaction.channel_id}"


@bot.tree.command(name="chamber", description="Play ECLIPSE Last Chamber with your server")
@app_commands.describe(action="Chamber action", wager="Your wager (100,000–2,000,000)", mode="Standard or jackpot lobby")
@app_commands.choices(action=[
    app_commands.Choice(name="Create lobby", value="create"),
    app_commands.Choice(name="Join lobby", value="join"),
    app_commands.Choice(name="Join jackpot", value="jackpot"),
    app_commands.Choice(name="Leave lobby", value="leave"),
    app_commands.Choice(name="Start game", value="start"),
    app_commands.Choice(name="Status", value="status"),
    app_commands.Choice(name="Cash out", value="cashout"),
    app_commands.Choice(name="Continue", value="continue"),
    app_commands.Choice(name="Cancel lobby", value="cancel"),
    app_commands.Choice(name="Rules", value="rules"),
])
@app_commands.choices(mode=[
    app_commands.Choice(name="Standard · 2+ players", value="standard"),
    app_commands.Choice(name="Jackpot · 4+ players", value="jackpot"),
])
async def chamber_command(
    interaction: discord.Interaction,
    action: app_commands.Choice[str],
    wager: app_commands.Range[int, 100_000, 2_000_000] | None = None,
    mode: app_commands.Choice[str] | None = None,
) -> None:
    manager = bot.chamber
    if manager is None:
        await interaction.response.send_message("Last Chamber is not initialized.", ephemeral=True)
        return
    session_scope = chamber_scope_for(interaction)
    wallet_scope = scope_for(interaction)
    user_id = str(interaction.user.id)
    selected = action.value
    try:
        if selected == "rules":
            await interaction.response.send_message(await manager.rules(), ephemeral=True)
            return
        if selected == "create":
            session = await manager.create(
                session_scope, wallet_scope, str(interaction.channel_id), user_id,
                mode.value if mode else "standard",
            )
            await interaction.response.send_message(manager.status_text(session))
            return
        if selected in {"join", "jackpot"}:
            if wager is None:
                await interaction.response.send_message("Provide a wager. Standard minimum is 100,000; jackpot minimum is 500,000.", ephemeral=True)
                return
            selected_mode = "jackpot" if selected == "jackpot" else (mode.value if mode else None)
            session = await manager.join(
                session_scope, wallet_scope, str(interaction.channel_id), user_id,
                interaction.user.display_name, wager, selected_mode,
            )
            await interaction.response.send_message(manager.status_text(session))
            return
        if selected == "status":
            session = manager.sessions.get(session_scope)
            if not session:
                await interaction.response.send_message("No chamber is open in this channel.", ephemeral=True)
            else:
                await interaction.response.send_message(manager.status_text(session))
            return
        if selected == "leave":
            session = await manager.leave(session_scope, user_id)
            await interaction.response.send_message(
                "Your lobby wager was refunded.\n" + (
                    manager.status_text(session) if session["status"] == "lobby"
                    else "The empty chamber was closed."
                )
            )
            return
        if selected == "start":
            session = await manager.start(session_scope, user_id)
            await interaction.response.send_message(
                "🌑 THE CHAMBER IS SEALED.\n" + manager.status_text(session)
            )
            return
        if selected == "cashout":
            result = await manager.cashout(session_scope, user_id)
            await interaction.response.send_message(
                f"♡ You cashed out {result['amount']:,} coins.\n" +
                manager.status_text(result["session"]),
                ephemeral=True,
            )
            return
        if selected == "continue":
            session = await manager.continue_game(session_scope, user_id)
            await interaction.response.send_message(
                "🌑 You chose to continue. The chamber keeps turning.\n" +
                manager.status_text(session),
                ephemeral=True,
            )
            return
        if selected == "cancel":
            refunded = await manager.cancel(session_scope, user_id)
            await interaction.response.send_message(
                f"🌑 Lobby cancelled. {refunded} player wager(s) refunded."
            )
            return
        await interaction.response.send_message("Unknown chamber action.", ephemeral=True)
    except ValueError as error:
        await interaction.response.send_message(str(error), ephemeral=True)


async def run() -> None:
    token = os.getenv("DISCORD_BOT_TOKEN", "").strip()
    if not token:
        raise RuntimeError("DISCORD_BOT_TOKEN is not configured; Discord runtime remains stopped.")
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, lambda: asyncio.create_task(bot.close()))
        except NotImplementedError:
            pass
    try:
        await bot.start(token)
    finally:
        if not bot.is_closed():
            await bot.close()


if __name__ == "__main__":
    try:
        asyncio.run(run())
    except Exception as exc:
        emit("fatal", error_type=type(exc).__name__, message=str(exc)[:240])
        raise

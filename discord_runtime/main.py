"""Managed ECLIPSE Discord runtime with Messenger-aligned game interactions."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import random
import signal
import sys
import time
import uuid
from functools import wraps
from collections import defaultdict, deque
from datetime import timedelta
from pathlib import Path

import discord
from discord import app_commands
from discord.ext import commands

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "shared" / "game-rules" / "python"))

from eclipse_rps import resolve_rps
from discord_runtime.chamber import DiscordChamberManager
from discord_runtime.banat_queue import DurableBanatQueue
from discord_runtime.social_games import render_social_game
from discord_runtime.game_rules import (
    BALL_ANSWERS, EXAM_QUESTIONS, GAME_COINS, GAME_XP, MAX_BET, RIDDLES, TRIVIA_QUESTIONS,
    blackjack_deal, blackjack_total, blackjack_outcome, choose_riddle,
    choose_work, coinflip, eight_ball, evaluate_slots,
    make_slots_grid, normalize_answer, reward_for_game,
    resolve_roll, rps_match, score_band, stable_score, winning_tax,
)

EVENT_PREFIX = "ECLIPSE_DISCORD_EVENT "
ACTIVE_SESSIONS: set[tuple[str, str]] = set()
GAME_START_LOCKS: dict[tuple[str, str], tuple[asyncio.Lock, int]] = {}
PENDING_RPG_RESPONSES: dict[str, asyncio.Future] = {}
PENDING_AI_RESPONSES: dict[str, asyncio.Future] = {}
PENDING_BANAT_RESPONSES: dict[str, asyncio.Future] = {}
PENDING_TRIGGER_RESPONSES: dict[str, asyncio.Future] = {}
PENDING_JAIDEN_RESPONSES: dict[str, asyncio.Future] = {}
BANAT_JOBS: dict[tuple[str, str], dict] = {}
ACTIVE_RPG_COMMANDS: set[tuple[str, str]] = set()
MESSAGE_WINDOWS: dict[tuple[str, str], deque[float]] = defaultdict(deque)
JOIN_WINDOWS: dict[str, deque[float]] = defaultdict(deque)
AUTOMOD_ENABLED: dict[str, bool] = {}
PARENT_READER_READY = asyncio.Event()


def serialize_game_start(callback):
    """Serialize command setup per player so simultaneous starts cannot bypass session checks."""
    @wraps(callback)
    async def wrapped(interaction, *args, **kwargs):
        key = session_key(interaction)
        entry = GAME_START_LOCKS.get(key)
        lock, users = entry if entry is not None else (asyncio.Lock(), 0)
        GAME_START_LOCKS[key] = (lock, users + 1)
        try:
            async with lock:
                return await callback(interaction, *args, **kwargs)
        finally:
            current = GAME_START_LOCKS.get(key)
            if current is not None and current[0] is lock:
                if current[1] <= 1:
                    GAME_START_LOCKS.pop(key, None)
                else:
                    GAME_START_LOCKS[key] = (lock, current[1] - 1)
    return wrapped


def serialized_action(callback):
    """Make each interactive view action atomic and reject actions after closure."""
    @wraps(callback)
    async def wrapped(self, interaction, *args, **kwargs):
        async with self.action_lock:
            if self.closed:
                await interaction.response.send_message(
                    "This game has already ended.", ephemeral=True
                )
                return
            return await callback(self, interaction, *args, **kwargs)
    return wrapped


def emit(kind: str, **payload) -> None:
    print(EVENT_PREFIX + json.dumps({"type": kind, **payload}), flush=True)


async def read_parent_responses() -> None:
    """Resolve requests sent to the Node host over the child's stdin pipe."""
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    protocol = asyncio.StreamReaderProtocol(reader)
    transport, _ = await loop.connect_read_pipe(lambda: protocol, sys.stdin)
    PARENT_READER_READY.set()
    try:
        while True:
            line = await reader.readline()
            if not line:
                return
            try:
                payload = json.loads(line)
            except (TypeError, json.JSONDecodeError):
                emit("ipc_invalid_response")
                continue
            if not isinstance(payload, dict):
                emit("ipc_invalid_response")
                continue
            if payload.get("type") == "jaiden_send":
                asyncio.create_task(deliver_jaiden_message(payload))
                continue
            if payload.get("type") not in {"rpg_response", "rpg_visibility_response", "ai_response", "banat_response", "banat_message_response", "jaiden_response"}:
                continue
            request_id = str(payload.get("request_id", ""))
            pending = PENDING_AI_RESPONSES if payload.get("type") == "ai_response" else PENDING_BANAT_RESPONSES if payload.get("type") == "banat_response" else PENDING_TRIGGER_RESPONSES if payload.get("type") == "banat_message_response" else PENDING_JAIDEN_RESPONSES if payload.get("type") == "jaiden_response" else PENDING_RPG_RESPONSES
            future = pending.get(request_id)
            if future is not None and not future.done():
                future.set_result(payload)
    finally:
        transport.close()


async def request_rpg_visibility(interaction: discord.Interaction, command: str) -> bool:
    request_id = uuid.uuid4().hex
    future = asyncio.get_running_loop().create_future()
    PENDING_RPG_RESPONSES[request_id] = future
    emit(
        "rpg_visibility",
        request_id=request_id,
        command=command,
        user_id=str(interaction.user.id),
    )
    try:
        result = await asyncio.wait_for(future, timeout=2)
        return bool(result.get("ephemeral", True))
    except asyncio.TimeoutError:
        # Prefer privacy if the host cannot classify before Discord's 3s ACK deadline.
        return True
    except Exception as error:
        emit("rpg_visibility_failed", error_type=type(error).__name__)
        return True
    finally:
        PENDING_RPG_RESPONSES.pop(request_id, None)


async def request_jaiden_command(
    interaction: discord.Interaction,
    action: str,
    target: discord.Member | None = None,
    context: str = "general",
) -> dict:
    request_id = uuid.uuid4().hex
    future = asyncio.get_running_loop().create_future()
    PENDING_JAIDEN_RESPONSES[request_id] = future
    emit(
        "jaiden_command",
        request_id=request_id,
        guild_id=str(interaction.guild_id),
        channel_id=str(interaction.channel_id),
        user_id=str(interaction.user.id),
        action=action,
        target_id=str(target.id) if target else None,
        target_name=str(target.display_name) if target else None,
        context=context,
    )
    try:
        return await asyncio.wait_for(future, timeout=15)
    finally:
        PENDING_JAIDEN_RESPONSES.pop(request_id, None)


async def deliver_jaiden_message(payload: dict) -> None:
    request_id = str(payload.get("request_id", ""))
    channel_id = str(payload.get("channel_id", ""))
    try:
        if not channel_id.isdigit():
            raise ValueError("Invalid Discord channel ID.")
        channel = bot.get_channel(int(channel_id))
        if channel is None:
            channel = await bot.fetch_channel(int(channel_id))
        content = str(payload.get("message", ""))
        if not content.strip():
            raise ValueError("Empty Jaiden message.")
        if payload.get("typing") is True:
            async with channel.typing():
                await channel.send(content[:1900], allowed_mentions=discord.AllowedMentions.none())
        else:
            await channel.send(content[:1900], allowed_mentions=discord.AllowedMentions.none())
        emit("jaiden_send_result", request_id=request_id, sent=True)
    except discord.Forbidden as error:
        emit("jaiden_send_result", request_id=request_id, sent=False, retryable=False, error="Discord permission denied.")
    except discord.HTTPException as error:
        status = int(getattr(error, "status", 0) or 0)
        retryable = status == 429 or status >= 500
        emit("jaiden_send_result", request_id=request_id, sent=False, retryable=retryable, error="Discord HTTP " + str(status or "error"))
    except Exception as error:
        emit("jaiden_send_result", request_id=request_id, sent=False, retryable=False, error=type(error).__name__)


async def request_banat_trigger(message: discord.Message) -> dict:
    request_id = uuid.uuid4().hex
    future = asyncio.get_running_loop().create_future()
    PENDING_TRIGGER_RESPONSES[request_id] = future
    reply_user_id = None
    if message.reference and message.reference.resolved:
        reply_user_id = str(getattr(getattr(message.reference.resolved, "author", None), "id", "")) or None
    mention_map = {str(member.id): True for member in message.mentions}
    emit(
        "banat_incoming_message",
        request_id=request_id,
        message=message.content,
        message_id=str(message.id),
        guild_id=str(message.guild.id),
        channel_id=str(message.channel.id),
        user_id=str(message.author.id),
        display_name=str(message.author.display_name),
        reply_user_id=reply_user_id,
        bot_user_id=str(bot.user.id) if bot.user else "",
        mentions=mention_map,
    )
    try:
        return await asyncio.wait_for(future, timeout=10)
    except asyncio.TimeoutError:
        emit("banat_trigger_timeout", guild_id=str(message.guild.id))
        return {}
    finally:
        PENDING_TRIGGER_RESPONSES.pop(request_id, None)


async def request_banat_command(interaction: discord.Interaction, mode: str, text: str | None = None, count: int | None = None) -> dict:
    request_id = uuid.uuid4().hex
    future = asyncio.get_running_loop().create_future()
    PENDING_BANAT_RESPONSES[request_id] = future
    emit(
        "banat_command",
        request_id=request_id,
        mode=mode,
        text=text,
        count=count,
        guild_id=str(interaction.guild_id) if interaction.guild_id else None,
        channel_id=str(interaction.channel_id),
        user_id=str(interaction.user.id),
        display_name=str(interaction.user.display_name),
    )
    try:
        return await asyncio.wait_for(future, timeout=10)
    finally:
        PENDING_BANAT_RESPONSES.pop(request_id, None)


async def request_ai_command(interaction: discord.Interaction, message: str) -> dict:
    request_id = uuid.uuid4().hex
    future = asyncio.get_running_loop().create_future()
    PENDING_AI_RESPONSES[request_id] = future
    emit(
        "ai_command",
        request_id=request_id,
        message=message,
        guild_id=str(interaction.guild_id) if interaction.guild_id else None,
        channel_id=str(interaction.channel_id),
        user_id=str(interaction.user.id),
        display_name=str(interaction.user.display_name),
    )
    try:
        return await asyncio.wait_for(future, timeout=55)
    finally:
        PENDING_AI_RESPONSES.pop(request_id, None)


async def request_rpg_command(interaction: discord.Interaction, command: str,
                              target: discord.User | None = None) -> dict:
    request_id = uuid.uuid4().hex
    future = asyncio.get_running_loop().create_future()
    PENDING_RPG_RESPONSES[request_id] = future
    emit(
        "rpg_command",
        request_id=request_id,
        command=command,
        guild_id=str(interaction.guild_id) if interaction.guild_id else None,
        channel_id=str(interaction.channel_id),
        user_id=str(interaction.user.id),
        display_name=str(interaction.user.display_name),
        target_user_id=str(target.id) if target else None,
    )
    try:
        return await asyncio.wait_for(future, timeout=70)
    finally:
        PENDING_RPG_RESPONSES.pop(request_id, None)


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
        self.action_lock = asyncio.Lock()

    def serialize_callback(self, callback):
        async def wrapped(interaction):
            async with self.action_lock:
                if self.closed:
                    await interaction.response.send_message(
                        "This game has already ended.", ephemeral=True
                    )
                    return
                return await callback(interaction)
        return wrapped

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if self.closed:
            await interaction.response.send_message("This game has already ended.", ephemeral=True)
            return False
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

    def close_session(self, *, stop: bool = True) -> None:
        self.closed = True
        ACTIVE_SESSIONS.discard(self.key)
        if stop:
            self.stop()

    async def on_timeout(self) -> None:
        async with self.action_lock:
            self.close_session(stop=False)


class ClaimGambleView(SessionView):
    def __init__(self, owner_id: int, scope_id: str, amount: int, source: str):
        super().__init__(owner_id, scope_id, timeout=300)
        self.amount = amount
        self.source = source

    @discord.ui.button(label="Keep it safe", style=discord.ButtonStyle.success)
    @serialized_action
    async def keep(self, interaction: discord.Interaction, button: discord.ui.Button):
        self.release()
        await interaction.response.edit_message(
            content=f"♡ Kept safely. {format_coins(self.amount)} coins stay in your wallet.",
            view=None,
        )

    @discord.ui.button(label="Gamble 50/50", style=discord.ButtonStyle.danger)
    @serialized_action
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
            button.callback = self.serialize_callback(self._make_callback(index))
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

    @serialized_action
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
    @serialized_action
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
    @serialized_action
    async def double_down(self, interaction: discord.Interaction, button: discord.ui.Button):
        if self.doubles >= self.max_doubles:
            await interaction.response.send_message("Maximum ladder reached. Cash out now.", ephemeral=True)
            return
        if random.randint(0, 1) != 0:
            result = await bot.store.forfeit_reserved_wager(self.wager_id)
            self.release()
            await interaction.response.edit_message(
                content=f"୨୧ THE STREAK BREAKS\nPending payout forfeited.\n"
                        f"Your original wager remains spent.\n{profile_line(result)}",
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
        async with self.action_lock:
            if self.closed:
                return
            self.closed = True
            try:
                await bot.store.forfeit_reserved_wager(self.wager_id)
            except Exception as error:
                emit("wager_timeout_settlement_failed", error_type=type(error).__name__)
            self.close_session(stop=False)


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
        for item in self.children:
            if isinstance(item, discord.ui.Button) and item.label == "Double down":
                item.disabled = not bool(wager_id)

    @discord.ui.button(label="Make a guess", style=discord.ButtonStyle.primary)
    async def make_guess(self, interaction: discord.Interaction, button: discord.ui.Button):
        await interaction.response.send_modal(AnswerModal(self, "NUMBER GUESS", f"Guess from {self.minimum} to {self.maximum}"))

    @discord.ui.button(label="Double down", style=discord.ButtonStyle.danger)
    @serialized_action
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

    @serialized_action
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
        async with self.action_lock:
            if self.closed:
                return
            self.closed = True
            if self.wager_id:
                try:
                    await bot.store.settle_reserved_wager(
                        self.wager_id, gross_payout=0, xp_delta=0, won=False,
                    )
                except Exception as error:
                    emit("guess_timeout_settlement_failed", error_type=type(error).__name__)
            self.close_session(stop=False)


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
    @serialized_action
    async def hit(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.draw(interaction)

    @discord.ui.button(label="Stand", style=discord.ButtonStyle.success)
    @serialized_action
    async def stand(self, interaction: discord.Interaction, button: discord.ui.Button):
        while blackjack_total(self.dealer) < 17 and self.deck:
            self.dealer.append(self.deck.pop())
        await self.finish(interaction, blackjack_outcome(self.player, self.dealer))

    @discord.ui.button(label="Double", style=discord.ButtonStyle.danger)
    @serialized_action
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
        async with self.action_lock:
            if self.closed:
                return
            self.closed = True
            try:
                await bot.store.settle_reserved_wager(
                    self.wager_id, gross_payout=0,
                    xp_delta=-(GAME_XP["blackjack"] // 2), won=False,
                )
            except Exception as error:
                emit("blackjack_timeout_settlement_failed", error_type=type(error).__name__)
            self.close_session(stop=False)


class ExamView(SessionView):
    def __init__(self, owner_id: int, scope_id: str, questions: list):
        super().__init__(owner_id, scope_id, timeout=None)
        self.questions = questions
        self.index = 0
        self.correct = 0
        self.answered = 0
        self.started_at = time.monotonic()
        self.message = None
        self.deadline_task: asyncio.Task | None = None
        self._install_buttons()

    def start_timer(self) -> None:
        self.deadline_task = asyncio.create_task(self._deadline())

    async def _deadline(self) -> None:
        await asyncio.sleep(15 * 60)
        async with self.action_lock:
            await self.finish(timed_out=True)

    def release(self) -> None:
        current = asyncio.current_task()
        if self.deadline_task and self.deadline_task is not current and not self.deadline_task.done():
            self.deadline_task.cancel()
        super().release()

    def _install_buttons(self):
        self.clear_items()
        for index, option in enumerate(self.questions[self.index][2]):
            button = discord.ui.Button(label=f"{chr(65 + index)} · {option[:60]}", row=index // 2)
            button.callback = self.serialize_callback(self._answer(index, self.index))
            self.add_item(button)

    def prompt(self) -> str:
        _qid, question, _options, _answer, subject, difficulty = self.questions[self.index]
        elapsed = max(0, 15 * 60 - int(time.monotonic() - self.started_at))
        minutes, seconds = divmod(elapsed, 60)
        return (
            f"🎓 ECLIPSE EXAM · QUESTION {self.index + 1}/20\n"
            f"Subject: {subject} · {difficulty}\n\n{question}\n\n"
            f"⏳ {minutes}:{seconds:02d} remaining"
        )

    def _answer(self, selected: int, question_index: int):
        async def callback(interaction: discord.Interaction):
            if question_index != self.index:
                await interaction.response.send_message("That question was already answered.", ephemeral=True)
                return
            if selected == self.questions[self.index][3]:
                self.correct += 1
            self.answered += 1
            self.index += 1
            if self.index < len(self.questions):
                self._install_buttons()
                await interaction.response.edit_message(content=self.prompt(), view=self)
                return
            await self.finish(interaction=interaction, timed_out=False)
        return callback

    async def finish(self, interaction: discord.Interaction | None = None, timed_out: bool = False):
        if self.closed:
            return
        self.closed = True
        passed = not timed_out and (self.correct / max(1, len(self.questions))) * 100 >= 70
        xp = 100 if passed else -50
        coins = 250 if passed else 0
        result = await bot.store.settle_game(
            self.scope_id, self.owner_id, xp_delta=xp, gross_payout=coins, won=passed,
        )
        stats = await bot.store.record_exam_result(
            self.scope_id, self.owner_id, score=self.correct,
            total=len(self.questions), answered=self.answered, passed=passed,
        )
        percent = round(self.correct / max(1, len(self.questions)) * 100)
        grade = (
            "S" if percent >= 95 else "A+" if percent >= 90 else "A" if percent >= 85
            else "B+" if percent >= 80 else "B" if percent >= 75 else "C" if percent >= 70
            else "D" if percent >= 60 else "F"
        )
        self.release()
        title = "⏳ TIME EXPIRED" if timed_out else "♡ EXAM PASSED" if passed else "୨୧ EXAM FAILED"
        text = (
            f"🎓 ECLIPSE EXAM · RESULTS\n{title}\n\n"
            f"Score: {self.correct}/{len(self.questions)}\n"
            f"Answered: {self.answered}/{len(self.questions)}\n"
            f"Accuracy: {percent}% · Grade: {grade}\nPass mark: 70%\n\n"
            f"XP: {xp:+,} · Coins: {coins:+,}\n"
            f"Exams: {stats['exams']} · Passed: {stats['passed']}\n"
            f"Best: {stats['best_percent']}% · Questions answered: {stats['questions_answered']}\n"
            f"{profile_line(result)}"
        )
        if interaction is not None:
            await interaction.response.edit_message(content=text, view=None)
        elif self.message is not None:
            try:
                await self.message.edit(content=text, view=None)
            except Exception as error:
                emit("exam_timeout_message_edit_failed", error_type=type(error).__name__)



class EclipseBot(commands.Bot):
    def __init__(self) -> None:
        intents = discord.Intents.default()
        intents.message_content = True
        intents.members = os.getenv("DISCORD_MEMBER_INTENT_ENABLED", "").strip().lower() in {"1", "true", "yes", "on"}
        super().__init__(command_prefix=commands.when_mentioned, intents=intents)
        self._heartbeat_task: asyncio.Task | None = None
        self._parent_reader_task: asyncio.Task | None = None
        self._started_monotonic = time.monotonic()
        self._gateway_connected = False
        self._command_count = 0
        self._command_error_count = 0
        self._guild_command_counts: dict[str, int] = defaultdict(int)
        self._guild_command_error_counts: dict[str, int] = defaultdict(int)
        self.store = None
        self.chamber: DiscordChamberManager | None = None
        self.raidguard_settings: dict[str, dict] = {}

    async def setup_hook(self) -> None:
        self._parent_reader_task = asyncio.create_task(read_parent_responses())
        await asyncio.wait_for(PARENT_READER_READY.wait(), timeout=5)
        from discord_runtime.store import create_store
        self.store = await create_store(os.getenv("DATABASE_URL", ""))
        recovered = await self.store.recover_open_wagers()
        if recovered:
            emit("pending_wagers_refunded", count=recovered)
        self.chamber = DiscordChamberManager(self, self.store.pool, logger=__import__("logging").getLogger("eclipse.discord.chamber"))
        await self.chamber.initialize()
        self.banat_queue = DurableBanatQueue(self.store.pool, self._send_banat_queue_message)
        await self.banat_queue.initialize()
        await self.banat_queue.resume()
        async with self.store.pool.acquire() as connection:
            await connection.execute("""
                CREATE TABLE IF NOT EXISTS eclipse_discord_moderation_settings (
                    guild_id TEXT PRIMARY KEY,
                    automod_enabled BOOLEAN NOT NULL DEFAULT FALSE,
                    updated_by TEXT,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            await connection.execute("""
                CREATE TABLE IF NOT EXISTS eclipse_discord_moderation_warnings (
                    id BIGSERIAL PRIMARY KEY,
                    guild_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    moderator_id TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            await connection.execute("""
                CREATE TABLE IF NOT EXISTS eclipse_discord_raidguard_settings (
                    guild_id TEXT PRIMARY KEY,
                    enabled BOOLEAN NOT NULL DEFAULT FALSE,
                    alert_channel_id TEXT,
                    updated_by TEXT,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            raid_rows = await connection.fetch(
                "SELECT guild_id, enabled, alert_channel_id FROM eclipse_discord_raidguard_settings"
            )
            rows = await connection.fetch(
                "SELECT guild_id, automod_enabled FROM eclipse_discord_moderation_settings"
            )
        AUTOMOD_ENABLED.update({str(row["guild_id"]): bool(row["automod_enabled"]) for row in rows})
        self.raidguard_settings.update({str(row["guild_id"]): {"enabled": bool(row["enabled"]), "alert_channel_id": str(row["alert_channel_id"] or "")} for row in raid_rows})
        guild_id = os.getenv("DISCORD_GUILD_ID", "").strip()
        sync_scope = "guild:" + guild_id if guild_id else "global"
        command_manifest = [
            command.to_dict(self.tree)
            for command in sorted(self.tree.get_commands(), key=lambda item: item.name)
        ]
        command_hash = hashlib.sha256(
            json.dumps(command_manifest, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
        ).hexdigest()
        async with self.store.pool.acquire() as connection:
            await connection.execute("""
                CREATE TABLE IF NOT EXISTS eclipse_discord_command_sync (
                    scope TEXT PRIMARY KEY,
                    command_hash TEXT NOT NULL,
                    synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            """)
            previous_hash = await connection.fetchval(
                "SELECT command_hash FROM eclipse_discord_command_sync WHERE scope = $1",
                sync_scope,
            )
        force_sync = os.getenv("DISCORD_FORCE_COMMAND_SYNC", "").strip().lower() in {"1", "true", "yes", "on"}
        if previous_hash == command_hash and not force_sync:
            emit("commands_sync_skipped", scope=sync_scope, reason="unchanged", count=len(command_manifest))
        else:
            try:
                if guild_id:
                    guild = discord.Object(id=int(guild_id))
                    self.tree.copy_global_to(guild=guild)
                    synced = await self.tree.sync(guild=guild)
                else:
                    synced = await self.tree.sync()
                async with self.store.pool.acquire() as connection:
                    await connection.execute("""
                        INSERT INTO eclipse_discord_command_sync (scope, command_hash, synced_at)
                        VALUES ($1, $2, NOW())
                        ON CONFLICT (scope) DO UPDATE
                        SET command_hash = EXCLUDED.command_hash, synced_at = NOW()
                    """, sync_scope, command_hash)
                emit("commands_synced", scope=sync_scope, count=len(synced), command_hash=command_hash[:12])
            except discord.HTTPException as error:
                emit(
                    "commands_sync_failed",
                    scope=sync_scope,
                    status=int(getattr(error, "status", 0) or 0),
                    retry_after=getattr(error, "retry_after", None),
                    error_type=type(error).__name__,
                )
                raise

    async def on_member_join(self, member: discord.Member) -> None:
        guild_id = str(member.guild.id)
        settings = self.raidguard_settings.get(guild_id) or {}
        if not settings.get("enabled"):
            return
        now = time.monotonic()
        window = JOIN_WINDOWS[guild_id]
        while window and now - window[0] > 30:
            window.popleft()
        window.append(now)
        if len(window) < 10:
            return
        try:
            await member.timeout(
                timedelta(minutes=10),
                reason="ECLIPSE RaidGuard: 10 or more joins within 30 seconds",
            )
            emit("raidguard_action", guild_id=guild_id, user_id=str(member.id), joins=len(window), action="timeout")
        except discord.Forbidden:
            emit("raidguard_action_failed", guild_id=guild_id, user_id=str(member.id), reason="missing_moderate_members_permission")
            return
        except Exception as error:
            emit("raidguard_action_failed", guild_id=guild_id, user_id=str(member.id), error_type=type(error).__name__)
            return
        channel_id = str(settings.get("alert_channel_id") or "")
        if channel_id.isdigit():
            channel = self.get_channel(int(channel_id))
            if channel is None:
                try:
                    channel = await self.fetch_channel(int(channel_id))
                except Exception:
                    channel = None
            if channel is not None:
                try:
                    await channel.send(
                        f"RaidGuard detected a join burst and timed out {member.mention} for 10 minutes.",
                        allowed_mentions=discord.AllowedMentions(users=True, roles=False, everyone=False),
                    )
                except Exception:
                    pass

    async def on_message(self, message: discord.Message) -> None:
        if message.author.bot or message.guild is None:
            return
        guild_id = str(message.guild.id)
        if message.content and not message.content.startswith("/"):
            emit(
                "jaiden_message",
                guild_id=guild_id,
                channel_id=str(message.channel.id),
                user_id=str(message.author.id),
                message=message.content[:2000],
            )
        if AUTOMOD_ENABLED.get(guild_id, False):
            key = (guild_id, str(message.author.id))
            now = time.monotonic()
            window = MESSAGE_WINDOWS[key]
            while window and now - window[0] > 8:
                window.popleft()
            window.append(now)
            if len(window) >= 9:
                window.clear()
                try:
                    await message.author.timeout(
                        timedelta(minutes=1),
                        reason="ECLIPSE AutoMod: message flood (9 messages within 8 seconds)",
                    )
                    async with self.store.pool.acquire() as connection:
                        await connection.execute(
                            """INSERT INTO eclipse_discord_moderation_warnings
                               (guild_id, user_id, moderator_id, reason)
                               VALUES ($1, $2, $3, $4)""",
                            guild_id, str(message.author.id), str(self.user.id if self.user else "0"),
                            "Automatic timeout: message flood",
                        )
                    await message.channel.send(
                        f"{message.author.mention} was timed out for 1 minute by ECLIPSE AutoMod.",
                        allowed_mentions=discord.AllowedMentions(users=True, roles=False, everyone=False),
                    )
                    emit("automod_action", guild_id=guild_id, user_id=str(message.author.id), action="timeout", reason="message_flood")
                    return
                except discord.Forbidden:
                    emit("automod_action_failed", guild_id=guild_id, user_id=str(message.author.id), reason="missing_moderate_members_permission")
                except Exception as error:
                    emit("automod_action_failed", guild_id=guild_id, user_id=str(message.author.id), error_type=type(error).__name__)
        # Explicit Messenger trigger phrases are evaluated using the existing
        # trigger pools; ordinary unaddressed chat is not auto-roasted.
        if message.content and not message.content.startswith("/"):
            result = await request_banat_trigger(message)
            reply = str(result.get("message") or "").strip()
            if reply:
                await message.channel.send(reply, allowed_mentions=discord.AllowedMentions.none())

    async def _send_banat_queue_message(self, channel_id: str, content: str) -> None:
        channel = self.get_channel(int(channel_id))
        if channel is None:
            channel = await self.fetch_channel(int(channel_id))
        await channel.send(content[:1900], allowed_mentions=discord.AllowedMentions.none())

    def _dashboard_metrics(self) -> dict:
        return {
            "guild_count": len(self.guilds),
            "member_count": sum(int(guild.member_count or len(guild.members)) for guild in self.guilds),
            "latency_ms": round(self.latency * 1000, 1) if self.latency is not None else None,
            "gateway_connected": self._gateway_connected and self.is_ready(),
            "connection_state": "CONNECTED" if self._gateway_connected and self.is_ready() else "DISCONNECTED",
            "command_count": self._command_count,
            "command_error_count": self._command_error_count,
            "registered_command_count": len(self.tree.get_commands()),
            "active_game_sessions": len(ACTIVE_SESSIONS),
            "uptime_seconds": max(0, int(time.monotonic() - self._started_monotonic)),
            "commands": [
                {"name": str(command.name)[:80], "description": str(command.description or "")[:100]}
                for command in self.tree.get_commands()
            ],
            "guilds": [
                {
                    "id": str(guild.id),
                    "name": str(guild.name)[:100],
                    "member_count": int(guild.member_count or len(guild.members)),
                    "commands_completed": self._guild_command_counts.get(str(guild.id), 0),
                    "commands_failed": self._guild_command_error_counts.get(str(guild.id), 0),
                }
                for guild in self.guilds
            ],
        }

    async def on_app_command_completion(self, interaction: discord.Interaction, command) -> None:
        self._command_count += 1
        if interaction.guild_id is not None:
            self._guild_command_counts[str(interaction.guild_id)] += 1
        emit(
            "command_completed",
            command=str(getattr(command, "qualified_name", "unknown"))[:80],
            guild_id=str(interaction.guild_id or "")[:32],
        )

    async def on_app_command_error(self, interaction: discord.Interaction, error: app_commands.AppCommandError) -> None:
        self._command_error_count += 1
        if interaction.guild_id is not None:
            self._guild_command_error_counts[str(interaction.guild_id)] += 1
        command = getattr(interaction, "command", None)
        emit(
            "command_failed",
            command=str(getattr(command, "qualified_name", "unknown"))[:80],
            error_type=type(error).__name__,
            guild_id=str(interaction.guild_id or "")[:32],
        )

    async def on_ready(self) -> None:
        self._gateway_connected = True
        emit("ready", user=str(self.user), user_id=str(self.user.id if self.user else ""), metrics=self._dashboard_metrics())
        if self._heartbeat_task is None or self._heartbeat_task.done():
            self._heartbeat_task = asyncio.create_task(self._heartbeat())

    async def on_disconnect(self) -> None:
        self._gateway_connected = False
        emit("gateway_disconnected", metrics=self._dashboard_metrics())

    async def on_resumed(self) -> None:
        self._gateway_connected = True
        emit("gateway_resumed", metrics=self._dashboard_metrics())

    async def _heartbeat(self) -> None:
        while not self.is_closed():
            emit("heartbeat", metrics=self._dashboard_metrics())
            await asyncio.sleep(10)

    async def close(self) -> None:
        emit("shutdown")
        if self._parent_reader_task:
            self._parent_reader_task.cancel()
            try:
                await self._parent_reader_task
            except asyncio.CancelledError:
                pass
            self._parent_reader_task = None
        if self._heartbeat_task:
            self._heartbeat_task.cancel()
            try:
                await self._heartbeat_task
            except asyncio.CancelledError:
                pass
            self._heartbeat_task = None
        try:
            if getattr(self, "banat_queue", None) is not None:
                await self.banat_queue.shutdown()
                self.banat_queue = None
            if self.chamber is not None:
                await self.chamber.shutdown()
                self.chamber = None
            if self.store is not None:
                await self.store.close()
                self.store = None
        finally:
            await super().close()


bot = EclipseBot()


@bot.tree.command(name="rpg", description="Play the complete ECLIPSE RPG system")
@app_commands.describe(
    command="RPG command and mode, e.g. help, profile, hunt, attack, dungeon enter",
    target="Optional player target for invite, ambush, or owner tools",
)
async def rpg_command(
    interaction: discord.Interaction,
    command: app_commands.Range[str, 1, 500],
    target: discord.User | None = None,
) -> None:
    scope = scope_for(interaction)
    key = (scope, str(interaction.user.id))
    if key in ACTIVE_RPG_COMMANDS:
        await interaction.response.send_message(
            "Finish your current RPG command before starting another one.", ephemeral=True
        )
        return
    ACTIVE_RPG_COMMANDS.add(key)
    try:
        private_response = await request_rpg_visibility(interaction, command)
        await interaction.response.defer(thinking=True, ephemeral=private_response)
        try:
            result = await request_rpg_command(interaction, command, target)
        except asyncio.TimeoutError:
            await interaction.followup.send(
                "The RPG host did not respond in time. Check the ECLIPSE runtime logs before retrying.",
                ephemeral=private_response,
            )
            return
        except Exception as error:
            emit("rpg_command_failed", error_type=type(error).__name__)
            await interaction.followup.send(
                "The RPG command could not be completed.", ephemeral=private_response
            )
            return

        response_is_private = bool(result.get("ephemeral", private_response))
        if not result.get("ok"):
            await interaction.followup.send(
                str(result.get("error") or "The RPG command failed.")[:1900],
                ephemeral=response_is_private,
            )
            return
        messages = result.get("messages") or []
        if not messages:
            messages = ["RPG command completed."]
        for message in messages:
            content = str(message)
            chunks = [content[index:index + 1900] for index in range(0, len(content), 1900)] or [""]
            for chunk in chunks:
                await interaction.followup.send(chunk, ephemeral=response_is_private)
    finally:
        ACTIVE_RPG_COMMANDS.discard(key)


@bot.tree.command(name="games", description="ECLIPSE game room, rules, and player status")
@app_commands.describe(action="Open the game menu, full rules, or your game status")
@app_commands.choices(action=[
    app_commands.Choice(name="Game menu", value="menu"),
    app_commands.Choice(name="All game rules", value="rules"),
    app_commands.Choice(name="My game status", value="status"),
])
async def games_command(
    interaction: discord.Interaction,
    action: app_commands.Choice[str] | None = None,
) -> None:
    selected = action.value if action else "menu"
    if selected == "status":
        profile = await bot.store.get_profile(scope_for(interaction), str(interaction.user.id))
        active = session_key(interaction) in ACTIVE_SESSIONS
        rpg_active = (scope_for(interaction), str(interaction.user.id)) in ACTIVE_RPG_COMMANDS
        session = "RPG COMMAND" if rpg_active else ("MINI-GAME" if active else "NONE")
        await interaction.response.send_message(
            "♡ ECLIPSE GAME STATUS ♡\n"
            f"Wallet: {profile['balance']:,} coins\nXP: {profile['xp']:,}\n"
            f"Games: {profile['games_played']:,} · Wins: {profile['wins']:,}\n"
            f"Daily streak: {profile['daily_streak']:,} · RPS streak: {profile['rps_streak']:,}\n"
            f"Active session: {session}",
            ephemeral=True,
        )
        return
    if selected == "rules":
        await interaction.response.send_message(
            "♡ ECLIPSE GAME RULES ♡\n"
            "RPS: best of three; win streak increases rewards.\n"
            "Roll: choose SAFE, BALANCED, or RISKY; cash out or risk up to three doubles.\n"
            "Coin Flip: call heads/tails; cash out or risk up to five doubles.\n"
            "Guess: choose a range; three attempts, optional wager and one double-down.\n"
            "Trivia: multiple choice from the full question bank; questions do not repeat until the cycle resets.\n"
            "Blackjack: hit, stand, or double once; aces adjust; natural blackjack pays 3:2.\n"
            "Slots: 3×3 weighted reels; five paylines; matching triples pay.\n"
            "Math and Riddle: submit an answer through the interactive prompt.\n"
            "8-Ball: ask a question (1–180 characters).\n"
            "Exam: 20 questions, 15-minute limit, 70% pass mark; choose a track with /exam.\n"
            "Daily / Work: cooldown-based rewards; choose safe keep or a 50/50 gamble.\n"
            "Social Chaos: 13 profile and pair modes; no wagers or permanent stat changes.\n"
            "Last Chamber: standard or jackpot multiplayer lobbies; create, join, start, cash out, continue, cancel, history, and rules.\n"
            "RPG: /rpg command:<mode> forwards to the Messenger RPG router, including character and quest handlers.\n"
            "Wallets and sessions are isolated by Discord server/player and do not merge with Messenger.",
            ephemeral=True,
        )
        return
    await interaction.response.send_message(
        "♡ ECLIPSE GAME ROOM ♡\n"
        "/game · RPS, Roll, Coin Flip, Guess, Trivia, Blackjack, Slots, Math, Riddle, 8-Ball, Exam\n"
        "/exam · mixed or subject-specific 20-question exam\n"
        "/daily · daily reward · /work · hourly work shift\n"
        "/social · all 13 Social Chaos modes (including pair games)\n"
        "/chamber · standard/jackpot multiplayer Last Chamber\n"
        "/rpg command:<mode> [target] · full Messenger RPG command system\n"
        "Use /games action:rules for complete rules or /games action:status for your profile.",
        ephemeral=True,
    )


@bot.tree.command(name="jaiden", description="Manage this channel's Jaiden Target and rotation")
@app_commands.default_permissions(manage_messages=True)
@app_commands.describe(
    action="Set or rotate targets, enable automation, inspect status, or control the countdown",
    target="Server member to add, set, or remove",
    context="Personality line style for the line action",
)
@app_commands.choices(action=[
    app_commands.Choice(name="Set active target", value="set"),
    app_commands.Choice(name="Add to rotation", value="add"),
    app_commands.Choice(name="Remove from rotation", value="remove"),
    app_commands.Choice(name="List rotation", value="list"),
    app_commands.Choice(name="Enable automation", value="enable"),
    app_commands.Choice(name="Disable automation", value="disable"),
    app_commands.Choice(name="Status", value="status"),
    app_commands.Choice(name="Force-start countdown", value="force-start"),
    app_commands.Choice(name="Stop countdown", value="stop"),
    app_commands.Choice(name="Queue personality line", value="line"),
])
@app_commands.choices(context=[
    app_commands.Choice(name="General", value="general"),
    app_commands.Choice(name="Insult / Roast", value="insult"),
    app_commands.Choice(name="Laugh", value="laugh"),
    app_commands.Choice(name="Command", value="command"),
    app_commands.Choice(name="Boast", value="boast"),
    app_commands.Choice(name="Slow / Delayed", value="slow"),
])
async def jaiden_command(
    interaction: discord.Interaction,
    action: app_commands.Choice[str],
    target: discord.Member | None = None,
    context: app_commands.Choice[str] | None = None,
) -> None:
    if interaction.guild is None or not (
        interaction.user.guild_permissions.manage_messages or
        interaction.user.guild_permissions.administrator
    ):
        await interaction.response.send_message("Manage Messages permission is required in a server.", ephemeral=True)
        return
    if target is not None and target.bot:
        await interaction.response.send_message("Choose a human server member, not a bot.", ephemeral=True)
        return
    if action.value in {"set", "add", "remove"} and target is None:
        await interaction.response.send_message("Select a server member for this action.", ephemeral=True)
        return
    await interaction.response.defer(thinking=True, ephemeral=True)
    try:
        result = await request_jaiden_command(
            interaction,
            action.value,
            target,
            context.value if context else "general",
        )
        if not result.get("ok"):
            await interaction.followup.send(str(result.get("error") or "Jaiden action failed."), ephemeral=True)
            return
        await interaction.followup.send(str(result.get("message") or "Jaiden action completed."), ephemeral=True)
    except asyncio.TimeoutError:
        await interaction.followup.send("Jaiden runtime did not respond in time.", ephemeral=True)


@bot.tree.command(name="banat", description="Run or stop ECLIPSE Normal Spam, Dogmode, or Custom Text")
@app_commands.default_permissions(manage_messages=True)
@app_commands.describe(
    action="Start, stop, or inspect the channel's Banat queue",
    mode="Reply mode (required for start)",
    text="Exact custom message (required only for Custom Text)",
    count="Normal Spam: up to 100 lines; Dogmode: up to 200 lines",
)
@app_commands.choices(action=[
    app_commands.Choice(name="Start", value="start"),
    app_commands.Choice(name="Stop", value="stop"),
    app_commands.Choice(name="Status", value="status"),
])
@app_commands.choices(mode=[
    app_commands.Choice(name="Normal Spam · 100 max", value="normal"),
    app_commands.Choice(name="Dogmode · 200 max", value="dogmode"),
    app_commands.Choice(name="Custom Text · exact", value="custom"),
])
async def banat_command(
    interaction: discord.Interaction,
    action: app_commands.Choice[str],
    mode: app_commands.Choice[str] | None = None,
    text: app_commands.Range[str, 1, 1800] | None = None,
    count: app_commands.Range[int, 1, 200] | None = None,
) -> None:
    if interaction.guild is None or not (
        interaction.user.guild_permissions.manage_messages or
        interaction.user.guild_permissions.administrator
    ):
        await interaction.response.send_message("Manage Messages permission is required in a server.", ephemeral=True)
        return
    queue = getattr(bot, "banat_queue", None)
    if queue is None:
        await interaction.response.send_message("Durable Banat queue is not ready.", ephemeral=True)
        return
    guild_id, channel_id = str(interaction.guild.id), str(interaction.channel_id)
    selected_action = action.value
    if selected_action == "status":
        status = await queue.status(guild_id, channel_id)
        if not status:
            await interaction.response.send_message("No Banat queue is running in this channel.", ephemeral=True)
        else:
            await interaction.response.send_message(
                f"Banat {status['status']}: {status['sent_count']}/{status['total']} messages sent.",
                ephemeral=True,
            )
        return
    if selected_action == "stop":
        stopped = await queue.stop(guild_id, channel_id)
        await interaction.response.send_message(
            "Banat queue stopped." if stopped else "No Banat queue is running in this channel.",
            ephemeral=True,
        )
        return
    if mode is None:
        await interaction.response.send_message("Choose Normal Spam, Dogmode, or Custom Text.", ephemeral=True)
        return
    if mode.value == "custom" and text is None:
        await interaction.response.send_message("Provide the exact Custom Text to send.", ephemeral=True)
        return
    requested_count = 1 if mode.value == "custom" else min(
        int(count or (100 if mode.value == "normal" else 200)),
        100 if mode.value == "normal" else 200,
    )
    await interaction.response.defer(thinking=True, ephemeral=True)
    try:
        result = await request_banat_command(interaction, mode.value, text, requested_count)
        if not result.get("ok"):
            await interaction.followup.send(str(result.get("error") or "Banat mode failed."), ephemeral=True)
            return
        messages = [str(item)[:1900] for item in result.get("messages", []) if str(item).strip()]
        if not messages:
            await interaction.followup.send("The selected Banat mode returned no messages.", ephemeral=True)
            return
        try:
            status = await queue.start(
                guild_id, channel_id, str(interaction.user.id), mode.value, messages, interval_seconds=2.5
            )
        except RuntimeError as error:
            await interaction.followup.send(str(error), ephemeral=True)
            return
        await interaction.followup.send(
            f"Banat queue started: {status['total']} messages at 2.5-second intervals. "
            "Progress is saved and resumes after a runtime restart.",
            ephemeral=True,
        )
    except asyncio.TimeoutError:
        await interaction.followup.send("The Banat host did not respond in time.", ephemeral=True)


@bot.tree.command(name="ai", description="Chat privately with the ECLIPSE AI companion")
@app_commands.describe(message="Message or AI control, e.g. hello, reset, off")
async def ai_command(interaction: discord.Interaction, message: app_commands.Range[str, 1, 1000]) -> None:
    await interaction.response.defer(thinking=True, ephemeral=True)
    try:
        result = await request_ai_command(interaction, str(message))
        if not result.get("ok"):
            await interaction.followup.send(str(result.get("error") or "The AI request failed."), ephemeral=True)
            return
        messages = result.get("messages") or ["No response was generated."]
        for index, content in enumerate(messages):
            safe_content = str(content)[:1900]
            if index == 0:
                await interaction.followup.send(safe_content, ephemeral=True)
            else:
                await interaction.followup.send(safe_content, ephemeral=True)
    except asyncio.TimeoutError:
        await interaction.followup.send(
            "The AI provider did not respond in time. Check the AI provider settings and logs.",
            ephemeral=True,
        )
    except Exception as error:
        emit("ai_command_failed", error_type=type(error).__name__)
        await interaction.followup.send("The AI request could not be completed.", ephemeral=True)


@bot.tree.command(name="automod", description="Configure ECLIPSE Discord flood protection")
@app_commands.default_permissions(manage_guild=True)
@app_commands.describe(action="Enable, disable, or inspect automatic flood protection")
@app_commands.choices(action=[
    app_commands.Choice(name="Status", value="status"),
    app_commands.Choice(name="Enable", value="on"),
    app_commands.Choice(name="Disable", value="off"),
])
async def automod_command(
    interaction: discord.Interaction,
    action: app_commands.Choice[str],
) -> None:
    if interaction.guild is None:
        await interaction.response.send_message("AutoMod is only available inside a server.", ephemeral=True)
        return
    permissions = interaction.user.guild_permissions
    if not (permissions.manage_guild or permissions.administrator):
        await interaction.response.send_message("Manage Server permission is required.", ephemeral=True)
        return
    guild_id = str(interaction.guild.id)
    selected = action.value
    if selected != "status":
        enabled = selected == "on"
        async with bot.store.pool.acquire() as connection:
            await connection.execute(
                """INSERT INTO eclipse_discord_moderation_settings
                   (guild_id, automod_enabled, updated_by, updated_at)
                   VALUES ($1, $2, $3, NOW())
                   ON CONFLICT (guild_id) DO UPDATE SET
                     automod_enabled = EXCLUDED.automod_enabled,
                     updated_by = EXCLUDED.updated_by,
                     updated_at = NOW()""",
                guild_id, enabled, str(interaction.user.id),
            )
        AUTOMOD_ENABLED[guild_id] = enabled
    enabled = AUTOMOD_ENABLED.get(guild_id, False)
    await interaction.response.send_message(
        "ECLIPSE AutoMod is **ON**." if enabled else "ECLIPSE AutoMod is **OFF**.",
        ephemeral=True,
    )


@bot.tree.command(name="raidguard", description="Configure opt-in Discord join-raid protection")
@app_commands.default_permissions(manage_guild=True)
@app_commands.choices(action=[
    app_commands.Choice(name="Status", value="status"),
    app_commands.Choice(name="Enable", value="on"),
    app_commands.Choice(name="Disable", value="off"),
])
async def raidguard_command(
    interaction: discord.Interaction,
    action: app_commands.Choice[str],
) -> None:
    if interaction.guild is None:
        await interaction.response.send_message("RaidGuard is only available inside a server.", ephemeral=True)
        return
    permissions = interaction.user.guild_permissions
    if not (permissions.manage_guild or permissions.administrator):
        await interaction.response.send_message("Manage Server permission is required.", ephemeral=True)
        return
    guild_id = str(interaction.guild.id)
    if action.value == "on" and not bot.intents.members:
        await interaction.response.send_message(
            "RaidGuard needs the Server Members Intent. Enable it in the Discord Developer Portal, "
            "then set DISCORD_MEMBER_INTENT_ENABLED=true in Render and restart the Discord runtime.",
            ephemeral=True,
        )
        return
    if action.value != "status":
        enabled = action.value == "on"
        channel_id = str(interaction.channel_id) if enabled else None
        async with bot.store.pool.acquire() as connection:
            await connection.execute(
                """INSERT INTO eclipse_discord_raidguard_settings
                   (guild_id, enabled, alert_channel_id, updated_by, updated_at)
                   VALUES ($1, $2, $3, $4, NOW())
                   ON CONFLICT (guild_id) DO UPDATE SET
                     enabled = EXCLUDED.enabled,
                     alert_channel_id = EXCLUDED.alert_channel_id,
                     updated_by = EXCLUDED.updated_by,
                     updated_at = NOW()""",
                guild_id, enabled, channel_id, str(interaction.user.id),
            )
        bot.raidguard_settings[guild_id] = {"enabled": enabled, "alert_channel_id": str(channel_id or "")}
    enabled = bool((bot.raidguard_settings.get(guild_id) or {}).get("enabled"))
    if enabled and not bot.intents.members:
        message = (
            "RaidGuard is saved as **ON** but currently inactive. Enable Server Members Intent "
            "in the Discord Developer Portal and set DISCORD_MEMBER_INTENT_ENABLED=true in Render."
        )
    elif enabled:
        message = (
            "RaidGuard is **ON**. A burst of 10 joins within 30 seconds triggers a 10-minute timeout "
            "for new arrivals until the burst subsides. Alerts are sent to this channel."
        )
    else:
        message = "RaidGuard is **OFF**."
    await interaction.response.send_message(message, ephemeral=True)


@bot.tree.command(name="moderate", description="Warn, timeout, kick, or ban a server member")
@app_commands.default_permissions(moderate_members=True)
@app_commands.describe(
    action="Moderation action",
    target="Member to moderate",
    reason="Reason recorded in the moderation log",
    duration_minutes="Timeout duration (1–40320 minutes)",
)
@app_commands.choices(action=[
    app_commands.Choice(name="Warn", value="warn"),
    app_commands.Choice(name="Timeout", value="timeout"),
    app_commands.Choice(name="Kick", value="kick"),
    app_commands.Choice(name="Ban", value="ban"),
])
async def moderate_command(
    interaction: discord.Interaction,
    action: app_commands.Choice[str],
    target: discord.Member,
    reason: app_commands.Range[str, 1, 400] = "No reason provided",
    duration_minutes: app_commands.Range[int, 1, 40320] = 10,
) -> None:
    if interaction.guild is None:
        await interaction.response.send_message("Moderation is server-only.", ephemeral=True)
        return
    permissions = interaction.user.guild_permissions
    selected = action.value
    required_permission = {
        "warn": permissions.moderate_members or permissions.manage_messages,
        "timeout": permissions.moderate_members,
        "kick": permissions.kick_members,
        "ban": permissions.ban_members,
    }.get(selected, False)
    if not (required_permission or permissions.administrator):
        await interaction.response.send_message(
            f"You do not have the Discord permission required for {selected}.",
            ephemeral=True,
        )
        return
    if target.id == interaction.user.id or target.id == (bot.user.id if bot.user else 0):
        await interaction.response.send_message("You cannot moderate yourself or the bot.", ephemeral=True)
        return
    if interaction.guild.owner_id != interaction.user.id and target.top_role >= interaction.user.top_role:
        await interaction.response.send_message("You cannot moderate a member with an equal or higher role.", ephemeral=True)
        return
    if target.top_role >= interaction.guild.me.top_role:
        await interaction.response.send_message("The bot's role must be above the target's role.", ephemeral=True)
        return
    guild_id, user_id = str(interaction.guild.id), str(target.id)
    selected_reason = str(reason).strip() or "No reason provided"
    try:
        if selected == "warn":
            async with bot.store.pool.acquire() as connection:
                await connection.execute(
                    """INSERT INTO eclipse_discord_moderation_warnings
                       (guild_id, user_id, moderator_id, reason)
                       VALUES ($1, $2, $3, $4)""",
                    guild_id, user_id, str(interaction.user.id), selected_reason,
                )
        elif selected == "timeout":
            await target.timeout(timedelta(minutes=duration_minutes), reason=selected_reason)
        elif selected == "kick":
            await target.kick(reason=selected_reason)
        elif selected == "ban":
            await interaction.guild.ban(target, reason=selected_reason, delete_message_seconds=0)
        await interaction.response.send_message(
            f"**{selected.title()}** applied to {target.mention}. Reason: {selected_reason}",
            ephemeral=True,
            allowed_mentions=discord.AllowedMentions.none(),
        )
        emit("moderation_action", guild_id=guild_id, user_id=user_id, moderator_id=str(interaction.user.id), action=selected)
    except discord.Forbidden:
        await interaction.response.send_message("Discord denied the action. Check the bot's role hierarchy and permissions.", ephemeral=True)
    except Exception as error:
        emit("moderation_action_failed", action=selected, error_type=type(error).__name__)
        await interaction.response.send_message("The moderation action failed. Check ECLIPSE logs.", ephemeral=True)


@bot.tree.command(name="warnings", description="View recent ECLIPSE moderation warnings for a member")
@app_commands.default_permissions(moderate_members=True)
async def warnings_command(
    interaction: discord.Interaction,
    target: discord.Member,
) -> None:
    if interaction.guild is None or not (
        interaction.user.guild_permissions.moderate_members or
        interaction.user.guild_permissions.manage_messages or
        interaction.user.guild_permissions.administrator
    ):
        await interaction.response.send_message("A moderation permission is required.", ephemeral=True)
        return
    async with bot.store.pool.acquire() as connection:
        rows = await connection.fetch(
            """SELECT moderator_id, reason, created_at
               FROM eclipse_discord_moderation_warnings
               WHERE guild_id = $1 AND user_id = $2
               ORDER BY created_at DESC LIMIT 10""",
            str(interaction.guild.id), str(target.id),
        )
    if not rows:
        content = f"{target.mention} has no recorded warnings."
    else:
        lines = [
            f"• <t:{int(row['created_at'].timestamp())}:R> — {str(row['reason'])[:180]} (by <@{row['moderator_id']}>)"
            for row in rows
        ]
        content = f"**Recent warnings for {target.display_name}**\n" + "\n".join(lines)
    await interaction.response.send_message(
        content,
        ephemeral=True,
        allowed_mentions=discord.AllowedMentions.none(),
    )


@bot.tree.command(name="unban", description="Unban a user by their Discord ID")
@app_commands.default_permissions(ban_members=True)
@app_commands.describe(user_id="Discord user ID", reason="Reason recorded in the audit log")
async def unban_command(
    interaction: discord.Interaction,
    user_id: app_commands.Range[str, 17, 22],
    reason: app_commands.Range[str, 1, 400] = "No reason provided",
) -> None:
    if interaction.guild is None or not interaction.user.guild_permissions.ban_members:
        await interaction.response.send_message("Ban Members permission is required in a server.", ephemeral=True)
        return
    if not str(user_id).isdigit():
        await interaction.response.send_message("Enter a numeric Discord user ID.", ephemeral=True)
        return
    try:
        user = await bot.fetch_user(int(user_id))
        await interaction.guild.unban(user, reason=str(reason))
        await interaction.response.send_message(f"Unbanned **{user}**.", ephemeral=True)
        emit("moderation_action", guild_id=str(interaction.guild.id), user_id=str(user.id), moderator_id=str(interaction.user.id), action="unban")
    except discord.NotFound:
        await interaction.response.send_message("That user is not currently banned (or the ID is invalid).", ephemeral=True)
    except discord.Forbidden:
        await interaction.response.send_message("Discord denied the unban. Check the bot's Ban Members permission.", ephemeral=True)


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
    mode="Choose a game", wager="Wager for roll, coinflip, blackjack, slots, or guess",
    choice="RPS move or coin side", minimum="Guess range minimum",
    maximum="Guess range maximum", question="Your 8-Ball question",
    tier="Dice risk tier", sides="Dice sides (2–1000)",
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
@serialize_game_start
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
    if game in {"guess", "trivia", "math", "riddle", "blackjack", "exam", "roll", "coinflip"} and key in ACTIVE_SESSIONS:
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
        try:
            await bot.store.record_gambling_win(scope_for(interaction), str(interaction.user.id))
        except Exception:
            await bot.store.refund_reserved_wager(wager_id, "roll_setup_failed")
            await interaction.response.send_message("The roll could not be opened; your wager was refunded.", ephemeral=True)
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
        try:
            await bot.store.record_gambling_win(scope_for(interaction), str(interaction.user.id))
        except Exception:
            await bot.store.refund_reserved_wager(wager_id, "coinflip_setup_failed")
            await interaction.response.send_message("The coinflip could not be opened; your wager was refunded.", ephemeral=True)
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
        prompt, options, answer = await bot.store.next_question("trivia", scope_for(interaction), TRIVIA_QUESTIONS)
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
        prompt, answers = await bot.store.next_question("riddle", scope_for(interaction), RIDDLES)
        view = TextAnswerView(interaction.user.id, scope_for(interaction), "riddle", prompt, accepted_answers=answers)
        ACTIVE_SESSIONS.add(key)
        await interaction.response.send_message(f"୨୧ A LITTLE MYSTERY ୨୧\n{prompt}", view=view, ephemeral=True)
        return

    if game == "8ball":
        if not question or len(question.strip()) > 180:
            await interaction.response.send_message("Add a question (1–180 characters).", ephemeral=True)
            return
        result = await settle_game(interaction, "8ball", True)
        await interaction.response.send_message(f"🎱 {question}\n{eight_ball()}\n{profile_line(result)}")
        return

    if game == "exam":
        questions = await bot.store.select_exam_questions(
            scope_for(interaction), str(interaction.user.id), EXAM_QUESTIONS, "mixed", 20,
        )
        view = ExamView(interaction.user.id, scope_for(interaction), questions)
        ACTIVE_SESSIONS.add(key)
        await interaction.response.send_message(view.prompt(), view=view, ephemeral=True)
        view.message = await interaction.original_response()
        view.start_timer()
        return




@bot.tree.command(name="exam", description="Start a 20-question ECLIPSE exam track")
@app_commands.describe(track="Choose an examination track")
@app_commands.choices(track=[
    app_commands.Choice(name="Mixed", value="mixed"),
    app_commands.Choice(name="Mathematics", value="math"),
    app_commands.Choice(name="English", value="english"),
    app_commands.Choice(name="Science", value="science"),
    app_commands.Choice(name="Physics", value="physics"),
    app_commands.Choice(name="Chemistry", value="chemistry"),
    app_commands.Choice(name="Biology", value="biology"),
    app_commands.Choice(name="Logic", value="logic"),
    app_commands.Choice(name="Geography", value="geography"),
])
@serialize_game_start
async def exam_command(interaction: discord.Interaction, track: app_commands.Choice[str]) -> None:
    key = session_key(interaction)
    if key in ACTIVE_SESSIONS:
        await interaction.response.send_message("♡ Finish your current ECLIPSE game first.", ephemeral=True)
        return
    try:
        questions = await bot.store.select_exam_questions(
            scope_for(interaction), str(interaction.user.id), EXAM_QUESTIONS, track.value, 20,
        )
    except ValueError as error:
        await interaction.response.send_message(str(error), ephemeral=True)
        return
    view = ExamView(interaction.user.id, scope_for(interaction), questions)
    ACTIVE_SESSIONS.add(key)
    await interaction.response.send_message(view.prompt(), view=view, ephemeral=True)
    view.message = await interaction.original_response()
    view.start_timer()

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
    app_commands.Choice(name="Rules", value="rules"),
])
async def social_command(
    interaction: discord.Interaction,
    mode: app_commands.Choice[str],
    target: str | None = None,
    other: str | None = None,
) -> None:
    kind = mode.value
    if kind == "rules":
        await interaction.response.send_message(
            "♡ SOCIAL CHAOS RULES ♡\n"
            "Single-target: Rizz, Simp, Clown, Aura, NPC, Delulu, Menace, Grass, Bro, and Roast.\n"
            "Pair modes: Compatibility, Ship, and Battle; provide both target and other.\n"
            "Scores are deterministic fictional profiles. No wagers, economy changes, RPG stats, or permanent data writes.",
            ephemeral=True,
        )
        return
    first = (target or interaction.user.display_name).strip()[:80]
    try:
        text = render_social_game(kind, first, other.strip()[:80] if other else None)
    except ValueError as error:
        await interaction.response.send_message(str(error), ephemeral=True)
        return
    await interaction.response.send_message(text)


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
    app_commands.Choice(name="History", value="history"),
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
        if selected == "history":
            history = await manager.history(session_scope, user_id)
            totals = history["totals"]
            recent = history["recent"]
            recent_lines = [
                f"#{row['id']} · {row['status'].upper()} · wager {row['wager']:,} · payout {row['payout']:,} · survived {row['survived_rounds']} rounds"
                for row in recent
            ] or ["No completed chamber games yet."]
            await interaction.response.send_message(
                "🌑 LAST CHAMBER · YOUR RECORD\n"
                f"Games: {totals.get('games', 0)} · Wins: {totals.get('victories', 0)} · Eliminations: {totals.get('eliminations', 0)}\n"
                f"Rounds survived: {totals.get('survived', 0)}\n"
                f"Coins won: {int(totals.get('coins_won', 0)):,} · Coins lost: {int(totals.get('coins_lost', 0)):,}\n\n"
                + "\n".join(recent_lines),
                ephemeral=True,
            )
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
            session = await manager.load_session(session_scope)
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
            permissions = getattr(interaction.user, "guild_permissions", None)
            is_admin = bool(permissions and (permissions.administrator or permissions.manage_guild))
            refunded = await manager.cancel(session_scope, user_id, is_admin=is_admin)
            await interaction.response.send_message(
                f"🌑 Lobby cancelled. {refunded} player wager(s) refunded."
            )
            return
        await interaction.response.send_message("Unknown chamber action.", ephemeral=True)
    except ValueError as error:
        await interaction.response.send_message(str(error), ephemeral=True)





# Preserve Messenger's !roulette and !lastchamber Last Chamber aliases.
def _make_chamber_alias():
    async def callback(
        interaction: discord.Interaction,
        action: app_commands.Choice[str],
        wager: app_commands.Range[int, 100_000, 2_000_000] | None = None,
        mode: app_commands.Choice[str] | None = None,
    ) -> None:
        await chamber_command.callback(interaction, action, wager, mode)

    callback = app_commands.choices(action=[
        app_commands.Choice(name="Create lobby", value="create"),
        app_commands.Choice(name="Join lobby", value="join"),
        app_commands.Choice(name="Join jackpot", value="jackpot"),
        app_commands.Choice(name="Leave lobby", value="leave"),
        app_commands.Choice(name="Start game", value="start"),
        app_commands.Choice(name="Status", value="status"),
        app_commands.Choice(name="Cash out", value="cashout"),
        app_commands.Choice(name="Continue", value="continue"),
        app_commands.Choice(name="Cancel lobby", value="cancel"),
        app_commands.Choice(name="History", value="history"),
        app_commands.Choice(name="Rules", value="rules"),
    ])(callback)
    return app_commands.choices(mode=[
        app_commands.Choice(name="Standard · 2+ players", value="standard"),
        app_commands.Choice(name="Jackpot · 4+ players", value="jackpot"),
    ])(callback)


for _chamber_alias in ("roulette", "lastchamber"):
    bot.tree.add_command(app_commands.Command(
        name=_chamber_alias,
        description="Play ECLIPSE Last Chamber",
        callback=_make_chamber_alias(),
    ))


# Messenger exposes Social Chaos as individual commands (for example !rizz and
# !compat). Keep the grouped /social command, while also registering native
# Discord slash-command equivalents so each Messenger mode is directly usable.
def _make_social_alias(mode: str):
    pair_mode = mode in {"compat", "ship", "battle"}

    if pair_mode:
        async def callback(
            interaction: discord.Interaction,
            first: app_commands.Range[str, 1, 80],
            second: app_commands.Range[str, 1, 80],
        ) -> None:
            try:
                content = render_social_game(mode, str(first).strip(), str(second).strip())
            except ValueError as error:
                await interaction.response.send_message(str(error), ephemeral=True)
                return
            await interaction.response.send_message(content)
    else:
        async def callback(
            interaction: discord.Interaction,
            target: app_commands.Range[str, 1, 80] | None = None,
        ) -> None:
            first = str(target or interaction.user.display_name).strip()
            try:
                content = render_social_game(mode, first)
            except ValueError as error:
                await interaction.response.send_message(str(error), ephemeral=True)
                return
            await interaction.response.send_message(content)

    return callback


for _social_mode in (
    "rizz", "simp", "clown", "aura", "npc", "delulu", "menace",
    "grass", "bro", "roast", "compat", "ship", "battle",
):
    bot.tree.add_command(app_commands.Command(
        name=_social_mode,
        description=f"Run the ECLIPSE { _social_mode.title() } Social Chaos game",
        callback=_make_social_alias(_social_mode),
    ))

# Preserve the Messenger compatibility alias as a first-class Discord command.
bot.tree.add_command(app_commands.Command(
    name="compatibility",
    description="Run the ECLIPSE compatibility check for two names",
    callback=_make_social_alias("compat"),
))

# Messenger's !vibes / !social / !socialgames aliases open the Social Chaos menu.
async def _social_menu_alias(interaction: discord.Interaction) -> None:
    await interaction.response.send_message(
        "♡ SOCIAL CHAOS ♡\n"
        "Single-player: /rizz /simp /clown /aura /npc /delulu /menace /grass /bro /roast\n"
        "Pair games: /compat /ship /battle\n"
        "Use /social mode:rules for the full rules.",
        ephemeral=True,
    )


for _social_alias in ("vibes", "socialgames"):
    bot.tree.add_command(app_commands.Command(
        name=_social_alias,
        description="Open the ECLIPSE Social Chaos menu",
        callback=_social_menu_alias,
    ))



# The grouped /game command remains available. These direct slash commands mirror
# Messenger's canonical game commands and aliases for faster, discoverable play.
def _make_game_alias(mode: str):
    mode_choice = app_commands.Choice(name=mode.upper(), value=mode)

    if mode == "rps":
        async def callback(interaction: discord.Interaction, choice: str) -> None:
            selected = app_commands.Choice(name=choice.title(), value=choice)
            await game_command(interaction, mode_choice, choice=selected)
        callback = app_commands.choices(choice=[
            app_commands.Choice(name="Rock", value="rock"),
            app_commands.Choice(name="Paper", value="paper"),
            app_commands.Choice(name="Scissors", value="scissors"),
        ])(callback)
    elif mode == "roll":
        async def callback(
            interaction: discord.Interaction,
            wager: app_commands.Range[int, 1, MAX_BET],
            sides: app_commands.Range[int, 2, 1000] = 100,
            tier: str = "normal",
        ) -> None:
            await game_command(
                interaction, mode_choice, wager=wager, sides=sides,
                tier=app_commands.Choice(name=tier.title(), value=tier),
            )
        callback = app_commands.choices(tier=[
            app_commands.Choice(name="Safe · 1.5x", value="safe"),
            app_commands.Choice(name="Balanced · 2x", value="normal"),
            app_commands.Choice(name="Risky · 4x", value="risky"),
        ])(callback)
    elif mode == "coinflip":
        async def callback(
            interaction: discord.Interaction,
            wager: app_commands.Range[int, 1, MAX_BET],
            choice: str,
        ) -> None:
            selected = app_commands.Choice(name=choice.title(), value=choice)
            await game_command(interaction, mode_choice, wager=wager, choice=selected)
        callback = app_commands.choices(choice=[
            app_commands.Choice(name="Heads", value="heads"),
            app_commands.Choice(name="Tails", value="tails"),
        ])(callback)
    elif mode == "guess":
        async def callback(
            interaction: discord.Interaction,
            minimum: app_commands.Range[int, 1, 1_000_000] = 1,
            maximum: app_commands.Range[int, 2, 1_000_000] = 100,
            wager: app_commands.Range[int, 1, MAX_BET] | None = None,
        ) -> None:
            await game_command(
                interaction, mode_choice, minimum=minimum, maximum=maximum, wager=wager,
            )
    elif mode in {"blackjack", "slots"}:
        async def callback(
            interaction: discord.Interaction,
            wager: app_commands.Range[int, 1, MAX_BET],
        ) -> None:
            await game_command(interaction, mode_choice, wager=wager)
    elif mode == "8ball":
        async def callback(
            interaction: discord.Interaction,
            question: app_commands.Range[str, 1, 180],
        ) -> None:
            await game_command(interaction, mode_choice, question=question)
    else:
        async def callback(interaction: discord.Interaction) -> None:
            await game_command(interaction, mode_choice)

    return callback


for _game_mode in (
    "rps", "roll", "coinflip", "guess", "trivia", "blackjack",
    "slots", "math", "riddle", "8ball",
):
    _game_alias_callback = _make_game_alias(_game_mode)
    bot.tree.add_command(app_commands.Command(
        name=_game_mode,
        description=f"Play ECLIPSE {_game_mode.upper()}",
        callback=_game_alias_callback,
    ))

for _game_alias, _game_mode in (("flip", "coinflip"), ("slot", "slots"),
                                ("bj", "blackjack"), ("8-ball", "8ball")):
    bot.tree.add_command(app_commands.Command(
        name=_game_alias,
        description=f"Play ECLIPSE {_game_mode.upper()}",
        callback=_make_game_alias(_game_mode),
    ))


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

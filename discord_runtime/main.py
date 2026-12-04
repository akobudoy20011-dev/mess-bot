"""Managed ECLIPSE Discord bot process; no public HTTP listener."""
from __future__ import annotations
import asyncio
import json
import os
import signal
import sys
from pathlib import Path

import discord
from discord import app_commands
from discord.ext import commands

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "shared" / "game-rules" / "python"))
from eclipse_rps import resolve_rps
from discord_runtime.game_rules import (
    blackjack_total, choose_trivia, coinflip, eight_ball, guess_result, roll, spin_slots,
)

def emit(kind: str, **payload) -> None:
    print("ECLIPSE_DISCORD_EVENT " + json.dumps({"type": kind, **payload}), flush=True)

class EclipseBot(commands.Bot):
    def __init__(self) -> None:
        super().__init__(command_prefix=commands.when_mentioned, intents=discord.Intents.none())
        self._heartbeat_task: asyncio.Task | None = None
        self.store = None

    async def setup_hook(self) -> None:
        from discord_runtime.store import create_store
        self.store = await create_store(os.getenv("DATABASE_URL", ""))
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
            if self.store is not None:
                await self.store.close()
                self.store = None
        finally:
            await super().close()

bot = EclipseBot()

async def record_game(interaction: discord.Interaction, won: bool = False) -> None:
    if bot.store is None:
        raise RuntimeError("Discord game store is not initialized.")
    scope_id = str(interaction.guild_id or ("dm:" + str(interaction.channel_id)))
    await bot.store.record_game(scope_id, str(interaction.user.id), won=won)


@bot.tree.command(name="games", description="Show ECLIPSE games available on Discord")
async def games_command(interaction: discord.Interaction) -> None:
    await interaction.response.send_message(
        "♡ ECLIPSE GAME ROOM ♡\n"
        "/game rps · Rock Paper Scissors\n"
        "/game roll · Dice Roll\n"
        "/game coinflip · Coin Flip\n"
        "/game guess · Number Guess\n"
        "/game trivia · Trivia\n"
        "/game blackjack · Blackjack\n"
        "/game slots · Slots\n"
        "/game 8ball · Magic 8-Ball",
        ephemeral=True,
    )


@bot.tree.command(name="balance", description="View your Discord ECLIPSE game profile")
async def balance_command(interaction: discord.Interaction) -> None:
    scope_id = str(interaction.guild_id or ("dm:" + str(interaction.channel_id)))
    profile = await bot.store.get_profile(scope_id, str(interaction.user.id))
    await interaction.response.send_message(
        f"♡ ECLIPSE PROFILE ♡\nCoins: {profile['balance']:,}\nXP: {profile['xp']:,}\n"
        f"Games: {profile['games_played']:,} · Wins: {profile['wins']:,}",
        ephemeral=True,
    )

@bot.tree.command(name="game", description="Play an ECLIPSE game")
@app_commands.describe(mode="Choose a game", choice="Your RPS choice or coin side",
                       guess="Your number guess (1–10)", question="Your 8-Ball question",
                       minimum="Minimum dice value", maximum="Maximum dice value")
@app_commands.choices(mode=[
    app_commands.Choice(name="Rock Paper Scissors", value="rps"),
    app_commands.Choice(name="Dice Roll", value="roll"),
    app_commands.Choice(name="Coin Flip", value="coinflip"),
    app_commands.Choice(name="Number Guess", value="guess"),
    app_commands.Choice(name="Trivia", value="trivia"),
    app_commands.Choice(name="Blackjack", value="blackjack"),
    app_commands.Choice(name="Slots", value="slots"),
    app_commands.Choice(name="Magic 8-Ball", value="8ball"),
])
@app_commands.choices(choice=[
    app_commands.Choice(name="Rock", value="rock"),
    app_commands.Choice(name="Paper", value="paper"),
    app_commands.Choice(name="Scissors", value="scissors"),
    app_commands.Choice(name="Heads", value="heads"),
    app_commands.Choice(name="Tails", value="tails"),
])
async def game_command(
    interaction: discord.Interaction,
    mode: app_commands.Choice[str],
    choice: app_commands.Choice[str] | None = None,
    guess: app_commands.Range[int, 1, 10] | None = None,
    question: str | None = None,
    minimum: app_commands.Range[int, 0, 1_000_000] = 1,
    maximum: app_commands.Range[int, 1, 1_000_000] = 100,
) -> None:
    import random
    game = mode.value
    if game == "rps":
        if choice is None or choice.value not in {"rock", "paper", "scissors"}:
            await interaction.response.send_message("Choose rock, paper, or scissors.", ephemeral=True)
            return
        opponent = random.choice(("rock", "paper", "scissors"))
        result = resolve_rps(choice.value, opponent)
        label = {"win": "You win!", "loss": "You lose!", "tie": "It's a tie!"}[result]
        await interaction.response.send_message(
            f"♡ ECLIPSE RPS ♡\nYou: {choice.value} · ECLIPSE: {opponent}\n{label}"
        )
        await record_game(interaction, won=result == "win")
        return
    if game == "roll":
        try:
            result = roll(minimum, maximum)
        except ValueError as error:
            await interaction.response.send_message(str(error), ephemeral=True)
            return
        await interaction.response.send_message(f"🎲 {interaction.user.display_name} rolled {result} ({minimum}–{maximum}).")
        await record_game(interaction)
        return
    if game == "coinflip":
        result = coinflip()
        if choice is None or choice.value not in {"heads", "tails"}:
            await interaction.response.send_message(f"🪙 The coin landed on {result}.")
            await record_game(interaction)
        else:
            await interaction.response.send_message(
                f"🪙 You chose {choice.value}. It landed on {result} — "
                + ("you got it!" if choice.value == result else "not this time.")
            )
            await record_game(interaction, won=choice.value == result)
        return
    if game == "guess":
        if guess is None:
            await interaction.response.send_message("Provide a guess from 1 to 10.", ephemeral=True)
            return
        secret = random.randint(1, 10)
        outcome = guess_result(secret, guess)
        message = f"The number was {secret}. " + (
            "Correct guess!" if outcome == "correct" else
            "Too low — try again next round." if outcome == "higher" else
            "Too high — try again next round."
        )
        await interaction.response.send_message(message)
        await record_game(interaction, won=outcome == "correct")
        return
    if game == "trivia":
        prompt, options, answer = choose_trivia()
        lines = [f"🧠 {prompt}"] + [f"{index + 1}. {option}" for index, option in enumerate(options)]
        lines.append(f"\nAnswer: {options[answer]}")
        await interaction.response.send_message("\n".join(lines), ephemeral=True)
        await record_game(interaction)
        return
    if game == "blackjack":
        player = [random.randint(1, 11), random.randint(1, 10)]
        dealer = [random.randint(1, 11), random.randint(1, 10)]
        player_total, dealer_total = blackjack_total(player), blackjack_total(dealer)
        outcome = "You win!" if player_total <= 21 and (dealer_total > 21 or player_total > dealer_total) else (
            "It's a tie!" if player_total == dealer_total else "Dealer wins."
        )
        await interaction.response.send_message(
            f"🃏 BLACKJACK\nYour hand: {player_total}\nDealer: {dealer_total}\n{outcome}"
        )
        await record_game(interaction, won=outcome == "You win!")
        return
    if game == "slots":
        first, second, third, multiplier = spin_slots()
        await interaction.response.send_message(
            f"🎰 ECLIPSE SLOTS\n[ {first} | {second} | {third} ]\n"
            + (f"Match! Payout multiplier: {multiplier}x (no wager in this mode)." if multiplier else "No match — spin again.")
        )
        await record_game(interaction, won=multiplier > 0)
        return
    if game == "8ball":
        if not question or len(question) > 180:
            await interaction.response.send_message("Add a question of 1–180 characters for the Magic 8-Ball.", ephemeral=True)
            return
        await interaction.response.send_message(f"🎱 {question}\n{eight_ball()}")
        await record_game(interaction)
        return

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

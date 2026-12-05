"""Exact deterministic Social Chaos profile renderers mirrored from Messenger."""
from __future__ import annotations

from discord_runtime.game_rules import score_band, stable_score

PROFILES = {
    "rizz": [
        ("THE STRUGGLER", "game still loading", "eye contact DLC required"),
        ("APPRENTICE", "some game detected", "keep cooking"),
        ("SMOOTH OPERATOR", "respectable game", "dangerously close to working"),
        ("HEART THIEF", "dangerously smooth", "the room noticed"),
        ("CHARISMA RAID BOSS", "walking charisma hazard", "please stop making it look easy"),
    ],
    "simp": [
        ("INDEPENDENT", "emotionally unavailable", "no allegations sustained"),
        ("SOFT SPOT", "light simp activity", "suspiciously wholesome"),
        ("DEVOTED", "the allegations are growing", "screenshots may exist"),
        ("DOWN BAD", "certified simp behavior", "defense counsel has resigned"),
        ("CATASTROPHIC", "down catastrophic", "the group chat knows"),
    ],
    "clown": [
        ("CITIZEN", "mostly normal", "the circus is closed"),
        ("ASSISTANT CLOWN", "minor clown activity", "one red nose issued"),
        ("CIRCUS REGULAR", "red nose detected", "suspicious honking reported"),
        ("RINGMASTER", "full circus operations", "three elephants have been notified"),
        ("CLOWN EMPEROR", "CEO of the circus", "the tent belongs to you now"),
    ],
    "aura": [
        ("DIMMED", "aura buffering", "try turning yourself off and on again"),
        ("NOTICEABLE", "aura detected", "small ripple in the room"),
        ("PRESENT", "strong presence", "people looked up"),
        ("MAIN CHARACTER", "main-character aura", "camera crew incoming"),
        ("EVENT BOSS", "the room changed temperature", "background music intensified"),
    ],
    "npc": [
        ("MAIN CHARACTER", "main character detected", "plot armor installed"),
        ("SIDE QUEST", "background character energy", "dialogue options available"),
        ("NPC", "NPC behavior observed", "default dialogue equipped"),
        ("QUEST GIVER", "dialogue options exhausted", "you have been given a mysterious task"),
        ("FINAL QUEST", "the quest giver has arrived", "everyone suddenly needs something from you"),
    ],
    "delulu": [
        ("GROUNDED", "grounded in reality", "reality still has admin access"),
        ("OPTIMIST", "slightly delulu", "one questionable assumption detected"),
        ("HOPEFUL", "optimism has entered the chat", "evidence is currently optional"),
        ("VISIONARY", "delusion department active", "reality has been placed on mute"),
        ("ARCHMAGE", "reality has been blocked", "the prophecy is self-written"),
    ],
    "menace": [
        ("CITIZEN", "harmless citizen", "public safety approves"),
        ("MISCHIEF", "mild menace", "one suspicious eyebrow raised"),
        ("SUSPECT", "questionable intentions", "authorities are taking notes"),
        ("THREAT", "public safety has concerns", "three warning signs deployed"),
        ("FINAL BOSS", "final boss behavior", "evacuation music detected"),
    ],
}
BRO_RESULTS = [
    "bro is locked in.", "bro is cooked.", "bro has aura.",
    "bro should not be trusted with the aux.", "bro needs sleep.",
    "bro is suspicious.", "bro has been promoted to bro-in-chief.",
    "bro survived the allegations.",
]
ROASTS = [
    "your Wi-Fi signal has more presence than you.",
    "you bring tutorial-level confidence to boss-level situations.",
    "even your autocorrect has stopped defending you.",
    "the council reviewed the evidence and requested a timeout.",
    "you somehow lost an argument with the loading screen.",
    "your aura filed for annual leave.",
    "your character build has one stat point and it is confidence.",
    "the patch notes specifically mentioned you.",
]
ARCHETYPES = [
    "CHAOTIC NEUTRAL", "ACCIDENTAL MAIN CHARACTER", "GROUP CHAT MENACE",
    "SUSPICIOUSLY WHOLESOME", "UNLICENSED LEGEND", "WALKING SIDE QUEST",
    "CERTIFIED WILDCARD", "PROBLEMATIC BUT ENTERTAINING",
]
BATTLE_REASONS = [
    "The council has reviewed the evidence.",
    "The vibes department has filed its report.",
    "Nobody understands the mathematics, including the mathematics.",
    "The scoreboard refuses to explain itself.",
    "Purely scientific. Probably.",
    "The room collectively went silent.",
    "An extremely serious committee approved this result.",
    "This outcome will be discussed for generations.",
]


def pair_score(kind: str, first: str, second: str) -> int:
    a, b = first.strip().lower(), second.strip().lower()
    return stable_score(kind, f"{a}|{b}")


def bar(score: int, size: int = 10) -> str:
    filled = int((score / 100) * size + 0.5)
    return "▰" * filled + "▱" * (size - filled)


def archetype(target: str) -> str:
    return ARCHETYPES[stable_score("archetype", target) % len(ARCHETYPES)]


def render_metric(kind: str, label: str, target: str, title: str, icon: str) -> str:
    score = stable_score(kind, target)
    rank, verdict, flavor = PROFILES[kind][min(4, score // 21)]
    secondary = stable_score(f"{kind}:secondary", target)
    consistency = stable_score(f"{kind}:consistency", target)
    secondary_label = "Smoothness" if label == "Rizz" else "Chaos"
    return "\n".join([
        f"╭──────── {icon} ECLIPSE ────────╮", f"          {title}",
        "╰──────────────────────────────╯", "", f"👤 {target}", f"🏷️ {rank}", "",
        f"{icon} {label}: {score}%", bar(score),
        "", f"⚡ {secondary_label}: {secondary}%", f"🧬 Consistency: {consistency}%",
        f"🎭 Archetype: {archetype(target)}", "", f"> {verdict}", f"↳ {flavor}", "",
        "♡ result generated by the highly questionable ECLIPSE laboratory ♡",
    ])


def render_grass(target: str) -> str:
    score = stable_score("grass", target)
    outside = 100 - score
    days = max(1, (score + 17) // 18)
    urgency = "CRITICAL" if score >= 80 else "ELEVATED" if score >= 55 else "NORMAL" if score >= 30 else "LOW"
    return "\n".join([
        "╭──────── 🌱 ECLIPSE ────────╮", "          TOUCH GRASS",
        "╰──────────────────────────────╯", "", f"👤 {target}",
        f"🌱 Grass proximity: {outside}%", bar(outside), "",
        f"🚨 Grass emergency: {urgency}", f"☀️ Recommended exposure: {days} day{'s' if days != 1 else ''}",
        f"🧭 Outdoor readiness: {stable_score('outdoor', target)}%", "",
        "> please go outside. respectfully." if score >= 70 else "> grass contact is currently acceptable.",
        f"↳ {'the screen has defeated you.' if score >= 70 else 'nature has not filed a complaint.'}",
    ])


def render_bro(target: str) -> str:
    score = stable_score("bro", target)
    loyalty = stable_score("bro:loyalty", target)
    aux = stable_score("bro:aux", target)
    return "\n".join([
        "╭──────── 🗿 ECLIPSE ────────╮", "            BRO CHECK",
        "╰──────────────────────────────╯", "", f"👤 {target}",
        f"🗿 Bro rating: {score}%", bar(score), "",
        f"🤝 Bro loyalty: {loyalty}%", f"🎧 Aux privileges: {aux}%",
        f"🏷️ Rank: {score_band(score)}", "", f"> {BRO_RESULTS[score % len(BRO_RESULTS)]}",
        f"↳ archetype: {archetype(target)}",
    ])


def render_roast(target: str) -> str:
    severity = stable_score("roast", target)
    creativity = stable_score("roast:creativity", target)
    mercy = 100 - stable_score("roast:mercy", target)
    return "\n".join([
        "╭──────── 🔥 ECLIPSE ────────╮", "          ROAST-O-METER",
        "╰──────────────────────────────╯", "", f"🎯 {target}",
        f"🔥 Severity: {severity}/100", bar(severity),
        f"🧠 Creativity: {creativity}%", f"🛡️ Mercy: {mercy}%", "",
        f"> {ROASTS[severity % len(ROASTS)]}", "",
        "⚠️ emotional damage protocol activated." if severity >= 80 else "♡ roast delivered with questionable affection.",
    ])


def render_compatibility(first: str, second: str) -> str:
    chemistry = pair_score("chemistry", first, second)
    vibe = pair_score("compatibility", first, second)
    chaos = pair_score("chaos", first, second)
    communication = pair_score("communication", first, second)
    score = int(chemistry * .35 + vibe * .30 + communication * .20 + (100 - chaos) * .15 + 0.5)
    verdict = "dangerously compatible." if score >= 85 else "the group chat may have a point." if score >= 70 else "the vibes could work." if score >= 50 else "the council recommends supervision."
    return "\n".join([
        "╭──────── 💞 ECLIPSE ────────╮", "       COMPATIBILITY LAB",
        "╰──────────────────────────────╯", "", f"💞 {first}", "       ×", f"💞 {second}", "",
        f"💗 Chemistry     {bar(chemistry, 8)} {chemistry}",
        f"🧿 Vibe match     {bar(vibe, 8)} {vibe}",
        f"💬 Communication  {bar(communication, 8)} {communication}",
        f"🌪️ Chaos risk     {bar(chaos, 8)} {chaos}", "",
        f"💘 Compatibility: {score}%", bar(score), f"🏷️ {score_band(score)}", "", f"> {verdict}",
    ])


def render_ship(first: str, second: str) -> str:
    score = pair_score("ship", first, second)
    chemistry = pair_score("ship:chemistry", first, second)
    chaos = pair_score("ship:chaos", first, second)
    status = "THE SHIP HAS LEFT THE HARBOR." if score >= 85 else "the ship is boarding." if score >= 65 else "the ship is still being assembled." if score >= 40 else "the ship has hit a decorative iceberg."
    return "\n".join([
        "╭──────── 🚢 ECLIPSE ────────╮", "           SHIP METER",
        "╰──────────────────────────────╯", "", f"🚢 {first} × {second}", "",
        f"💗 Ship strength {score}%", bar(score), f"✨ Chemistry      {chemistry}%",
        f"🛟 Stability      {100 - chaos}%", f"🌪️ Chaos factor   {chaos}%",
        "", f"🏷️ Status: {score_band(score)}", f"> {status}",
    ])


def render_battle(first: str, second: str) -> str:
    stats = []
    totals = []
    for name in (first, second):
        aura, rizz = stable_score("aura", name), stable_score("rizz", name)
        clown, menace = stable_score("clown", name), stable_score("menace", name)
        stats.append((aura, rizz, menace, clown))
        totals.append(aura * 2 + rizz * 3 + menace - clown)
    a, b = totals
    tie = a == b
    winner = "IT'S A DRAW" if tie else first if a > b else second
    gap = abs(a - b)
    momentum = stable_score("momentum", f"{first}|{second}")
    lines = ["╭──────── ⚔️ ECLIPSE ────────╮", "          SOCIAL BATTLE",
             "╰──────────────────────────────╯", ""]
    for index, (name, (aura, rizz, menace, clown), total) in enumerate(zip((first, second), stats, totals)):
        lines += [
            f"⚔️ {name}", f"🧿 Aura   {bar(aura, 8)} {aura}",
            f"💘 Rizz   {bar(rizz, 8)} {rizz}", f"😈 Menace {bar(menace, 8)} {menace}",
            f"🤡 Clown  {bar(clown, 8)} {clown}", f"⚡ Power: {total}", "",
        ]
        if index == 0:
            lines += ["             VS", ""]
    lines += [
        "━━━━━━━━━━━━━━━━━━", f"🏆 {winner}",
        "The universe refused to choose." if tie else f"Victory margin: {gap}",
        f"🌪️ Battle momentum: {momentum}%", "",
        "Both contestants remain equally unserious." if tie else BATTLE_REASONS[gap % len(BATTLE_REASONS)],
    ]
    return "\n".join(lines)


def render_social_game(kind: str, first: str, second: str | None = None) -> str:
    if kind in PROFILES:
        labels = {
            "rizz": ("Rizz", "RIZZ PROFILE", "💘"),
            "simp": ("Simp Level", "SIMP CASE FILE", "🫡"),
            "clown": ("Clownery", "CLOWN PROFILE", "🤡"),
            "aura": ("Aura", "AURA PROFILE", "🧿"),
            "npc": ("NPC Level", "NPC CASE FILE", "🎮"),
            "delulu": ("Delulu Level", "REALITY AUDIT", "🌀"),
            "menace": ("Menace Level", "THREAT ASSESSMENT", "😈"),
        }
        label, title, icon = labels[kind]
        return render_metric(kind, label, first, title, icon)
    if kind == "grass": return render_grass(first)
    if kind == "bro": return render_bro(first)
    if kind == "roast": return render_roast(first)
    if not second:
        raise ValueError("This social game needs two names.")
    if kind in {"compat", "compatibility"}: return render_compatibility(first, second)
    if kind == "ship": return render_ship(first, second)
    if kind == "battle": return render_battle(first, second)
    raise ValueError("Unknown Social Chaos game.")

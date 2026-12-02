"use strict";

// Describes shipped capabilities without creating a second execution path.
// "available" means an existing handler/control is present; "planned" is not
// selectable and must never be presented as a live feature.
const MODES = Object.freeze([
  { id: "banat", name: "Banat", category: "personality", status: "available", surface: "Messenger listener", description: "Trigger-based banter and rotating reply pools.", controls: ["slash toggles", "trigger pools", "humanized typing"] },
  { id: "jaiden-banat", name: "Jaiden Banat", category: "personality", status: "available", surface: "Jaiden targeting", description: "Jaiden-specific reply personality and targeting behavior.", controls: ["personality settings", "target nickname", "reply timing"] },
  { id: "normal-spam", name: "Normal Spam", category: "messaging", status: "available", surface: "Burst & Roast", description: "Uses the existing normal banat message collection.", controls: ["message cap", "delay", "cooldown", "optional time checks"] },
  { id: "dogmode", name: "Dogmode", category: "messaging", status: "available", surface: "Burst & Roast", description: "Uses the existing Dogmode collection with configured name suffixes.", controls: ["message cap", "delay", "cooldown", "suffix names"] },
  { id: "custom-text", name: "Custom Text", category: "messaging", status: "available", surface: "Burst & Roast", description: "Sends the saved custom message exactly as configured.", controls: ["custom message", "message cap", "delay", "cooldown"] },
  { id: "burst", name: "Burst", category: "automation", status: "available", surface: "Burst & Roast", description: "Runs a bounded message batch in selected known groups.", controls: ["maximum 700 messages", "delay", "cooldown", "stop"] },
  { id: "roast", name: "Roast", category: "automation", status: "available", surface: "Burst & Roast", description: "Runs a single-message roast action in selected known groups.", controls: ["selected groups", "stop"] },
  { id: "jaiden-target", name: "Jaiden Auto Target", category: "targeting", status: "available", surface: "Jaiden controls", description: "Target selection, countdown, and target-personality controls.", controls: ["target selection", "countdown", "cooldown", "reply mode"] },
  { id: "pm-center", name: "PM Center", category: "interaction", status: "available", surface: "PM Center", description: "Owner-controlled private-message interaction tools.", controls: ["member selection", "owner authorization"] },
  { id: "pm-battles", name: "PM Battles", category: "interaction", status: "available", surface: "PM Center", description: "Owner-controlled private conversation battle flow.", controls: ["battle controls", "cognitive delay", "self-laugh settings"] },
  { id: "social-chaos-games", name: "Social Chaos & Games", category: "entertainment", status: "available", surface: "Games", description: "Existing social prompts, mini-games, trivia, and riddles.", controls: ["individual game commands"] },
  { id: "normal", name: "Normal", category: "group preset", status: "available", surface: "Group settings", description: "Standard per-group behavior with Banat replies and games enabled.", controls: ["per-group profile", "explicit apply", "restore previous settings"] },
  { id: "quiet", name: "Quiet", category: "group preset", status: "available", surface: "Group settings", description: "Keeps the bot and games available while disabling Banat replies in the selected group.", controls: ["per-group profile", "explicit apply"] },
  { id: "peace", name: "Peace", category: "group preset", status: "available", surface: "Group settings", description: "Keeps the bot online but disables Banat replies and games in the selected group.", controls: ["per-group profile", "explicit apply"] },
  { id: "chaos", name: "Chaos", category: "personality", status: "planned", surface: null, description: "Proposed global preset; existing Chaos game content is separate.", controls: [] },
  { id: "off", name: "Off", category: "group preset", status: "available", surface: "Group settings", description: "Disables the bot, Banat replies, and games in the selected group.", controls: ["per-group profile", "explicit apply", "manual re-enable"] },
]);

const GROUP_PRESETS = Object.freeze([
  {
    id: "normal",
    name: "Normal",
    description: "Standard group behavior with Banat replies and games enabled.",
    settings: Object.freeze({ bot_enabled: true, roast_enabled: true, slash_pool_enabled: false, fun_enabled: true }),
  },
  {
    id: "quiet",
    name: "Quiet",
    description: "Keeps the bot and games available while disabling Banat replies.",
    settings: Object.freeze({ bot_enabled: true, roast_enabled: false, slash_pool_enabled: false, fun_enabled: true }),
  },
  {
    id: "peace",
    name: "Peace",
    description: "Keeps the bot online but disables Banat replies and games.",
    settings: Object.freeze({ bot_enabled: true, roast_enabled: false, slash_pool_enabled: false, fun_enabled: false }),
  },
  {
    id: "off",
    name: "Off",
    description: "Disables the bot, Banat replies, and games for this group.",
    settings: Object.freeze({ bot_enabled: false, roast_enabled: false, slash_pool_enabled: false, fun_enabled: false }),
  },
]);

function getTrollControlCatalog() {
  return {
    version: 1,
    generated_at: new Date().toISOString(),
    selection_changes_runtime: false,
    group_presets: GROUP_PRESETS.map(preset => ({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      settings: { ...preset.settings },
    })),
    modes: MODES.map(mode => ({ ...mode, controls: [...mode.controls] })),
  };
}

module.exports = { MODES, GROUP_PRESETS, getTrollControlCatalog };

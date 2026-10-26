# Supporter Mode — Scoped Implementation Plan

## Locked product choices
- Trigger only on messages authored by the configured owner account ("you").
- The bot's own messages/roasts are not triggers.
- Each group chat is assigned manually to one specific connected supporter account.
- Emoji is configurable in the dashboard, with server-side validation and safe fallback.

## Scope
1. Add a separate Supporter Mode panel to the admin dashboard. Keep it separate from existing Banat/Jaiden/reaction settings.
2. Persist Supporter Mode settings separately from the existing `reaction_engine` preference.
3. Model supporter accounts explicitly: stable account ID/label, connection state, and the group IDs assigned to that account. Never store raw cookies/session exports in dashboard settings.
4. Add group-level enable/disable, account assignment, custom emoji, per-group cooldown, and a visible activity/error status.
5. Add a dedicated event handler that only accepts owner-authored message events, checks group assignment and connection state, applies cooldown/deduplication, then attempts one reaction.
6. Keep existing laugh/reaction behavior unchanged unless a message is explicitly handled by Supporter Mode. Avoid double reactions from the existing engine and Supporter Mode.
7. Add sanitized logs for account label, group ID, message event ID, outcome, and error category. Do not log cookies, API keys, or message content.

## Multi-account prerequisite
The current runtime visibly uses a shared active Messenger API from its existing login flow. Before enabling a second account, inspect and prove that independent sessions can coexist safely. If not supported, ship the panel with account management marked unavailable and do not simulate connected accounts or silently route through the primary account. Do not use extra accounts to bypass rate limits or platform restrictions.

## Out of scope
- No changes to Jaiden Target countdown, Banat text generation, games, typing indicators, or existing reaction defaults.
- No automatic assignment of every group to every account.
- No mass reaction fan-out across accounts.
- No deployment or merge as part of this work.

## Acceptance tests
- Non-owner messages never trigger Supporter Mode.
- Owner messages trigger only in enabled, assigned groups.
- One event cannot cause duplicate reactions.
- Custom emoji is validated and persisted.
- Cooldown is isolated by group/account and survives repeated event delivery.
- Disconnected/unverified account assignment fails closed with clear UI status.
- Existing reaction-engine tests and defaults remain unchanged.
- Syntax, bot tests/audit, dashboard typecheck/lint/build pass.

## Delivery sequence
1. Implement the dashboard panel and a separate API/settings contract.
2. Implement bot persistence, validation, event routing, deduplication, and tests.
3. Verify whether multi-session support exists; only then wire independent account selection.
4. Open linked PRs for bot and dashboard. Leave them unmerged and do not deploy.

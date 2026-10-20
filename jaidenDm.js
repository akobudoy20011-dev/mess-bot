'use strict';

const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  follow_up_interval_minutes: 2,
  max_consecutive_banters: 4,
  reply_style: 'jaiden',
  silence_behavior: 'once',
  trigger_phrases: ['hi', 'hello', 'hey'],
});

function normalizeSettings(input = {}, current = DEFAULT_SETTINGS) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const interval = Number(source.follow_up_interval_minutes ?? current.follow_up_interval_minutes);
  const maximum = Number(source.max_consecutive_banters ?? current.max_consecutive_banters);
  const style = String(source.reply_style ?? current.reply_style);
  const silence = String(source.silence_behavior ?? current.silence_behavior);
  const rawPhrases = source.trigger_phrases ?? current.trigger_phrases;
  if (!Number.isInteger(interval) || interval < 1 || interval > 1440) throw new Error('Follow-up interval must be an integer from 1 to 1440 minutes.');
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 10) throw new Error('Maximum consecutive banters must be an integer from 1 to 10.');
  if (!['jaiden', 'off'].includes(style)) throw new Error('Reply style must be jaiden or off.');
  if (!['once', 'pause'].includes(silence)) throw new Error('Silence behavior must be once or pause.');
  if (!Array.isArray(rawPhrases)) throw new Error('Trigger phrases must be a list.');
  const seen = new Set();
  const phrases = [];
  for (const value of rawPhrases.slice(0, 20)) {
    const phrase = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const key = phrase.toLocaleLowerCase();
    if (phrase && !seen.has(key)) { seen.add(key); phrases.push(phrase); }
  }
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : Boolean(current.enabled),
    follow_up_interval_minutes: interval,
    max_consecutive_banters: maximum,
    reply_style: style,
    silence_behavior: silence,
    trigger_phrases: phrases,
  };
}

function normalizeText(value) { return String(value || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase(); }
function isOptOut(text) { return /^(?:stop|stop messaging me|don't message me|dont message me|no more messages|unsubscribe|jaiden dm off)$/i.test(normalizeText(text)); }
function matchesTrigger(text, phrases) {
  const normalized = normalizeText(text);
  return Boolean(normalized && Array.isArray(phrases) && phrases.some((p) => {
    const trigger = normalizeText(p);
    return trigger && (normalized === trigger || normalized.startsWith(trigger + ' '));
  }));
}

function createJaidenDmController({ db, getApi, resolveTargetName, pickReply, sendViaTraffic, log = console, schedulerIntervalMs = 15000, now = Date.now } = {}) {
  if (!db || typeof db.query !== 'function') throw new TypeError('Jaiden DM requires db.query.');
  if (typeof getApi !== 'function' || typeof resolveTargetName !== 'function' || typeof pickReply !== 'function' || typeof sendViaTraffic !== 'function') throw new TypeError('Jaiden DM requires API, name resolver, reply selector, and traffic-governed send adapters.');
  let schemaPromise = null;
  let scheduler = null;
  let featureEnabled = true;
  const suppressedRecipients = new Set();
  const inboundTokens = new Map();
  const incomingChains = new Map();
  const scheduledTokens = new Map();
  const countingRecipients = new Set();
  const diagnostics = { startedAt: now(), lastInboundAt: null, lastInboundOutcome: 'not_seen', lastInboundReason: null, lastSendAt: null, lastSendOutcome: 'not_seen', lastSendReason: null, inboundEvents: 0, rejectedEvents: 0, sendAttempts: 0, sendSuccesses: 0, sendFailures: 0, lastDiagnosticAt: null };
  let diagnosticsTimer = null;
  const sessionToken = (session) => String(session && session.last_inbound_at || '') + ':' + String(session && session.last_inbound_message_id || '');
  const invalidateRecipient = (recipientId) => { const id = String(recipientId); suppressedRecipients.add(id); inboundTokens.set(id, 'cancelled:' + String(now())); };

  async function ensureSchema() {
    if (schemaPromise) return schemaPromise;
    schemaPromise = (async () => {
      await db.query("CREATE TABLE IF NOT EXISTS jaiden_dm_config (id INTEGER PRIMARY KEY CHECK (id = 1), enabled BOOLEAN NOT NULL DEFAULT TRUE, follow_up_interval_seconds INTEGER NOT NULL DEFAULT 120, max_consecutive_banters INTEGER NOT NULL DEFAULT 4, reply_style TEXT NOT NULL DEFAULT 'jaiden', silence_behavior TEXT NOT NULL DEFAULT 'once', trigger_phrases JSONB NOT NULL DEFAULT jsonb_build_array('hi','hello','hey'), updated_at BIGINT NOT NULL DEFAULT 0)");
      await db.query("CREATE TABLE IF NOT EXISTS jaiden_dm_sessions (recipient_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, recipient_name TEXT, status TEXT NOT NULL DEFAULT 'paused', opted_out_at BIGINT, last_inbound_at BIGINT, last_inbound_message_id TEXT, last_outbound_at BIGINT, consecutive_replies INTEGER NOT NULL DEFAULT 0, follow_up_sent_for_inbound_at BIGINT, updated_at BIGINT NOT NULL DEFAULT 0)");
      await db.query("ALTER TABLE jaiden_dm_sessions ADD COLUMN IF NOT EXISTS recipient_name TEXT, ADD COLUMN IF NOT EXISTS source_group_id TEXT, ADD COLUMN IF NOT EXISTS source_group_name TEXT, ADD COLUMN IF NOT EXISTS opted_out_at BIGINT, ADD COLUMN IF NOT EXISTS last_inbound_at BIGINT, ADD COLUMN IF NOT EXISTS last_inbound_message_id TEXT, ADD COLUMN IF NOT EXISTS last_outbound_at BIGINT, ADD COLUMN IF NOT EXISTS consecutive_replies INTEGER NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS follow_up_sent_for_inbound_at BIGINT, ADD COLUMN IF NOT EXISTS updated_at BIGINT NOT NULL DEFAULT 0");
      await db.query("INSERT INTO jaiden_dm_config (id, enabled, follow_up_interval_seconds, max_consecutive_banters, reply_style, silence_behavior, trigger_phrases, updated_at) VALUES (1, TRUE, 120, 4, 'jaiden', 'once', jsonb_build_array('hi','hello','hey'), $1) ON CONFLICT (id) DO NOTHING", [now()]);
    })().catch((error) => { schemaPromise = null; throw error; });
    return schemaPromise;
  }

  async function getSettings() {
    await ensureSchema();
    const result = await db.query("SELECT enabled, follow_up_interval_seconds, max_consecutive_banters, reply_style, silence_behavior, trigger_phrases FROM jaiden_dm_config WHERE id = 1");
    const row = result.rows[0] || {};
    return normalizeSettings({
      enabled: row.enabled,
      follow_up_interval_minutes: Number(row.follow_up_interval_seconds || 120) / 60,
      max_consecutive_banters: row.max_consecutive_banters,
      reply_style: row.reply_style,
      silence_behavior: row.silence_behavior,
      trigger_phrases: row.trigger_phrases,
    });
  }

  async function saveSettings(input) {
    const settings = normalizeSettings(input, await getSettings());
    await db.query("UPDATE jaiden_dm_config SET enabled=$1, follow_up_interval_seconds=$2, max_consecutive_banters=$3, reply_style=$4, silence_behavior=$5, trigger_phrases=$6::jsonb, updated_at=$7 WHERE id=1",
      [settings.enabled, settings.follow_up_interval_minutes * 60, settings.max_consecutive_banters, settings.reply_style, settings.silence_behavior, JSON.stringify(settings.trigger_phrases), now()]);
    featureEnabled = settings.enabled && settings.reply_style === 'jaiden';
    if (!featureEnabled) {
      const active = await db.query("SELECT recipient_id FROM jaiden_dm_sessions WHERE status='active' AND opted_out_at IS NULL");
      for (const row of active.rows) invalidateRecipient(row.recipient_id);
      await db.query("UPDATE jaiden_dm_sessions SET status='paused', updated_at=$1 WHERE status='active' AND opted_out_at IS NULL", [now()]);
    }
    return settings;
  }

  function cleanId(value) {
    const id = String(value || '').trim();
    return /^[0-9A-Za-z:_-]{1,128}$/.test(id) ? id : '';
  }

  function sendMessage(api, text, threadId, recipientId, token) {
    diagnostics.sendAttempts += 1;
    diagnostics.lastSendAt = now();
    diagnostics.lastSendOutcome = 'queued';
    diagnostics.lastSendReason = null;
    return new Promise((resolve, reject) => {
      if (!api || typeof sendViaTraffic !== 'function') {
        log.warn && log.warn('[JAIDEN-PM-DIAG] send_blocked', JSON.stringify({ reason: 'traffic_queue_unavailable', recipientPresent: Boolean(recipientId) }));
        return reject(new Error('Messenger traffic send queue is unavailable.'));
      }
      let settled = false;
      const done = (error, info) => {
        if (settled) return;
        settled = true;
        if (error) {
          diagnostics.sendFailures += 1;
          diagnostics.lastSendOutcome = 'failed';
          diagnostics.lastSendReason = String(error.message || error).slice(0, 240);
          log.warn && log.warn('[JAIDEN-PM-DIAG] send_callback_error', JSON.stringify({ recipientPresent: Boolean(recipientId), error: diagnostics.lastSendReason }));
          reject(error);
        } else {
          diagnostics.sendSuccesses += 1;
          diagnostics.lastSendOutcome = 'sent_callback_confirmed';
          diagnostics.lastSendReason = null;
          log.info && log.info('[JAIDEN-PM-DIAG] send_callback_success', JSON.stringify({ recipientPresent: Boolean(recipientId), messageIdPresent: Boolean(info && (info.messageID || info.messageId)) }));
          resolve(info || {});
        }
      };
      try { sendViaTraffic(api, text, threadId, done, null, () => featureEnabled && !suppressedRecipients.has(String(recipientId)) && inboundTokens.get(String(recipientId)) === token); }
      catch (error) { done(error); }
    });
  }

  async function makeReply(api, session) {
    const resolved = await resolveTargetName(api, session.thread_id, session.recipient_id, { savedName: session.recipient_name });
    const name = typeof resolved === 'string' ? resolved : resolved && resolved.name;
    return pickReply(session.thread_id, name || 'you');
  }

  async function sendForSession(session, followUp = false) {
    const settings = await getSettings();
    if (!settings.enabled || settings.reply_style !== 'jaiden') return false;
    const recipientId = String(session.recipient_id);
    const expectedToken = sessionToken(session);
    if (scheduledTokens.get(recipientId) === expectedToken) return false;
    scheduledTokens.set(recipientId, expectedToken);
    try {
      const api = getApi();
      if (!api) return false;
      const result = await db.query("SELECT * FROM jaiden_dm_sessions WHERE recipient_id=$1 AND status='active' AND opted_out_at IS NULL", [recipientId]);
      log.info && log.info('[JAIDEN-PM-DIAG] send_session_lookup', JSON.stringify({ sessionFound: Boolean(result.rows[0]), recipientPresent: Boolean(recipientId), expectedStatus: 'active' }));
      const current = result.rows[0];
      if (!current || String(current.thread_id) !== String(session.thread_id) || sessionToken(current) !== expectedToken) {
        log.info && log.info('[JAIDEN-PM-DIAG] send_aborted', JSON.stringify({ reason: !current ? 'session_not_active_or_opted_out' : String(current.thread_id) !== String(session.thread_id) ? 'thread_mismatch' : 'session_token_changed' }));
        return false;
      }
      const text = await makeReply(api, current);
      if (!text) {
        log.warn && log.warn('[JAIDEN-PM-DIAG] send_aborted', JSON.stringify({ reason: 'reply_generator_empty' }));
        return false;
      }
      log.info && log.info('[JAIDEN-PM-DIAG] send_queued', JSON.stringify({ recipientPresent: Boolean(recipientId), textLength: String(text).length, followUp }));
      await sendMessage(api, text, current.thread_id, current.recipient_id, expectedToken);
      const updated = await db.query("UPDATE jaiden_dm_sessions SET last_outbound_at=$1, consecutive_replies=consecutive_replies+1, status=CASE WHEN $2::boolean OR consecutive_replies+1 >= $3 THEN 'waiting' ELSE 'active' END, updated_at=$1 WHERE recipient_id=$4 AND status='active' AND opted_out_at IS NULL AND last_inbound_at=$5 AND last_inbound_message_id IS NOT DISTINCT FROM $6 RETURNING consecutive_replies",
        [now(), followUp, settings.max_consecutive_banters, current.recipient_id, current.last_inbound_at, current.last_inbound_message_id || null]);
      
      const count = Number(updated.rows[0] && updated.rows[0].consecutive_replies || 0);
      if (followUp || count >= settings.max_consecutive_banters) invalidateRecipient(recipientId);
      return Boolean(updated.rows[0]);
    } finally {
      if (scheduledTokens.get(recipientId) === expectedToken) scheduledTokens.delete(recipientId);
    }
  }

  async function isVerifiedDirectThread(api, threadId, recipientId, ownId) {
    if (!api || typeof api.getThreadInfo !== 'function' || !threadId || !recipientId || !ownId) return false;
    try {
      const result = await callApi(api, 'getThreadInfo', [threadId], 5000);
      if (!result || typeof result !== 'object') return false;

      // ws3-fca forks wrap the record differently: direct record, keyed map,
      // {threadInfo}, {data}, or a one-item array. Unwrap known containers only.
      let info = result;
      for (let depth = 0; depth < 5; depth += 1) {
        if (Array.isArray(info)) {
          if (info.length !== 1 || !info[0] || typeof info[0] !== 'object') break;
          info = info[0];
          continue;
        }
        if (!info || typeof info !== 'object') break;
        const keyed = info[threadId];
        if (keyed && typeof keyed === 'object') { info = keyed; continue; }
        const nested = info.threadInfo || info.thread_info || info.data || info.result;
        if (nested && typeof nested === 'object' && nested !== info) { info = nested; continue; }
        break;
      }
      if (Array.isArray(info) || !info || typeof info !== 'object') return false;

      const groupFlag = info.isGroup ?? info.is_group ?? info.isGroupThread ?? info.is_group_thread;
      const threadType = String(info.threadType ?? info.thread_type ?? info.type ?? '').toUpperCase();
      if (groupFlag === true || groupFlag === 1 || ['GROUP', 'ROOM', 'GROUP_CHAT'].includes(threadType)) return false;
      if (groupFlag === false || groupFlag === 0) return true;

      // Participant collections may be nested under common ws3-fca response
      // keys, or represented as a map instead of an array.
      const ids = new Set();
      const seen = new Set();
      const collect = (value, depth = 0) => {
        if (!value || depth > 4 || typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        if (Array.isArray(value)) {
          for (const item of value) {
            if (item && typeof item === 'object') {
              const id = cleanId(item.userID || item.userId || item.id || item.uid || item.participantID || item.participantId);
              if (id) ids.add(id);
              else collect(item, depth + 1);
            } else {
              const id = cleanId(item);
              if (id) ids.add(id);
            }
          }
          return;
        }
        for (const key of ['participantIDs', 'participantIds', 'participants', 'participantList', 'participant_list', 'userInfo', 'participantInfo', 'participant_info', 'members']) {
          if (value[key] && typeof value[key] === 'object') collect(value[key], depth + 1);
        }
        for (const [key, item] of Object.entries(value)) {
          if (/^\d{5,}$/.test(key) && item && typeof item === 'object') ids.add(cleanId(key));
        }
      };
      collect(info);
      ids.delete('');
      // Fail closed unless the library gives explicit DM evidence or a complete
      // two-person roster. Do not turn unknown group events into private replies.
      return ids.size === 2 && ids.has(recipientId) && ids.has(ownId);
    } catch (error) {
      log.info && log.info('[JAIDEN-PM-DIAG] thread_verification_error', JSON.stringify({ reason: String(error && (error.message || error)).slice(0, 160) }));
      return false;
    }
  }
  async function processIncoming(api, event) {
    try {
      if (!event || !['message', 'message_reply'].includes(String(event.type || ''))) return false;
      diagnostics.inboundEvents += 1;
      diagnostics.lastInboundAt = now();
      diagnostics.lastInboundOutcome = 'received';
      diagnostics.lastInboundReason = null;
      const recipientId = cleanId(event.senderID || event.senderId || event.authorID || event.author);
      const threadId = cleanId(event.threadID || event.threadId || event.thread_id);
      // ws3-fca versions and MQTT message variants may expose text on different
      // fields. Accept only explicit text fields; never stringify the whole event.
      const body = String(
        event.body ??
        event.text ??
        event.message?.body ??
        event.message?.text ??
        event.message?.content ??
        event.message?.message?.body ??
        event.message?.message?.text ??
        event.message?.data?.body ??
        event.message?.data?.text ??
        event.data?.body ??
        event.data?.text ??
        ''
      ).trim();
      if (!recipientId || !threadId || !body) {
        const reason = !recipientId ? 'missing_sender' : !threadId ? 'missing_thread' : 'empty_body';
        diagnostics.rejectedEvents += 1;
        diagnostics.lastInboundOutcome = 'rejected';
        diagnostics.lastInboundReason = reason;
        log.info && log.info('[JAIDEN-PM-DIAG] inbound_rejected', JSON.stringify({
          reason,
          eventType: String(event && event.type || ''),
          hasBodyField: Object.prototype.hasOwnProperty.call(event, 'body'),
          hasTextField: Object.prototype.hasOwnProperty.call(event, 'text'),
          hasMessageObject: Boolean(event.message && typeof event.message === 'object'),
          senderEqualsThread: recipientId === threadId
        }));
        return false;
      }
      let ownId = '';
      try { ownId = cleanId(api && typeof api.getCurrentUserID === 'function' ? api.getCurrentUserID() : ''); } catch (_) {}
      if (ownId && recipientId === ownId) {
        log.info && log.info('[JAIDEN-PM-DIAG] inbound_rejected', JSON.stringify({ reason: 'own_message' }));
        return false;
      }
      // ws3-fca forks place group metadata on different event wrappers.
      // Only explicit DM metadata may bypass thread lookup; explicit group
      // metadata always wins, and unknown shapes still require verification.
      const groupFlags = [
        event.isGroup, event.is_group, event.isGroupThread, event.is_group_thread,
        event.message?.isGroup, event.message?.is_group, event.message?.isGroupThread, event.message?.is_group_thread,
        event.data?.isGroup, event.data?.is_group, event.data?.isGroupThread, event.data?.is_group_thread
      ].filter(flag => flag !== null && flag !== undefined);
      // Group evidence takes precedence across every wrapper; never let an
      // earlier false value mask a later explicit group marker.
      const explicitlyGroup = groupFlags.some(flag => flag === true || flag === 1);
      const explicitlyDirect = !explicitlyGroup && groupFlags.some(flag => flag === false || flag === 0);
      const verifiedDirectThread = explicitlyGroup
        ? false
        : threadId !== recipientId && (!ownId || threadId !== ownId)
          ? (explicitlyDirect || await isVerifiedDirectThread(api, threadId, recipientId, ownId))
          : true;
      if (explicitlyGroup || !verifiedDirectThread) {
        diagnostics.rejectedEvents += 1;
        diagnostics.lastInboundOutcome = 'rejected';
        diagnostics.lastInboundReason = 'not_direct_message';
        log.info && log.info('[JAIDEN-PM-DIAG] inbound_rejected', JSON.stringify({
          reason: 'not_direct_message',
          eventType: String(event.type || ''),
          senderMatchesThread: false,
          threadMatchesBot: Boolean(ownId && threadId === ownId)
        }));
        return false;
      }
      log.info && log.info('[JAIDEN-PM-DIAG] inbound_accepted_for_lookup', JSON.stringify({ eventType: String(event.type), senderPresent: true, threadPresent: true, directMessage: true, bodyLength: body.length, messageIdPresent: Boolean(event.messageID || event.messageId) }));
      await ensureSchema();
      const rawTimestamp = Number(event.timestamp || event.timestampMS || event.timestamp_ms);
      const timestamp = rawTimestamp > 0 ? (rawTimestamp < 1e12 ? rawTimestamp * 1000 : rawTimestamp) : now();
      const messageId = String(event.messageID || event.messageId || '').slice(0, 200) || null;
      inboundTokens.set(recipientId, String(timestamp) + ':' + String(messageId || ''));
      if (isOptOut(body)) {
        suppressedRecipients.add(recipientId);
        await db.query("INSERT INTO jaiden_dm_sessions (recipient_id,thread_id,status,opted_out_at,updated_at) VALUES ($1,$2,'opted_out',$3,$3) ON CONFLICT (recipient_id) DO UPDATE SET thread_id=EXCLUDED.thread_id,status='opted_out',opted_out_at=EXCLUDED.opted_out_at,follow_up_sent_for_inbound_at=EXCLUDED.opted_out_at,updated_at=EXCLUDED.updated_at",
          [recipientId, threadId, now()]);
        return true;
      }
      let found = await db.query("SELECT * FROM jaiden_dm_sessions WHERE recipient_id=$1 LIMIT 1", [recipientId]);
      let session = found.rows[0];
      if (!session) {
        diagnostics.lastInboundOutcome = 'rejected'; diagnostics.lastInboundReason = 'no_dashboard_recipient_session';
        log.info && log.info('[JAIDEN-PM-DIAG] inbound_rejected', JSON.stringify({ reason: 'no_dashboard_recipient_session' }));
        return false;
      }
      if (session.opted_out_at || session.status === 'opted_out') {
        log.info && log.info('[JAIDEN-PM-DIAG] inbound_suppressed', JSON.stringify({ reason: 'recipient_opted_out' }));
        return true;
      }
      if (String(session.thread_id) !== threadId && !(ownId && threadId === ownId && String(session.thread_id) === recipientId) && !verifiedDirectThread) {
        log.info && log.info('[JAIDEN-PM-DIAG] inbound_rejected', JSON.stringify({ reason: 'session_thread_mismatch' }));
        return false;
      }
      const settings = await getSettings();
      if (!settings.enabled || settings.reply_style !== 'jaiden') {
        log.info && log.info('[JAIDEN-PM-DIAG] inbound_suppressed', JSON.stringify({ reason: !settings.enabled ? 'feature_disabled' : 'reply_style_mismatch' }));
        return true;
      }
      const status = String(session.status || 'paused');
      const countRequested = /^(?:count(?: to)? 100|count to one hundred|start counting|count)$/i.test(normalizeText(body));
      const triggerMatched = matchesTrigger(body, settings.trigger_phrases);
      const shouldResume = status === 'paused' || countRequested || countingRecipients.has(recipientId) || (status === 'waiting' && triggerMatched);
      log.info && log.info('[JAIDEN-PM-DIAG] inbound_session_decision', JSON.stringify({ status, triggerMatched, countRequested, shouldResume, consecutiveReplies: Number(session.consecutive_replies || 0) }));
      if (shouldResume) suppressedRecipients.delete(recipientId);
      const nextStatus = shouldResume ? 'active' : status;
      const count = shouldResume ? 0 : Number(session.consecutive_replies || 0);
      await db.query("UPDATE jaiden_dm_sessions SET last_inbound_at=$1,last_inbound_message_id=$2,follow_up_sent_for_inbound_at=NULL,status=$3,consecutive_replies=$4,updated_at=$1 WHERE recipient_id=$5 AND opted_out_at IS NULL",
        [timestamp, messageId, nextStatus, count, recipientId]);
      if (!shouldResume && (status === 'paused' || status === 'waiting')) {
        log.info && log.info('[JAIDEN-PM-DIAG] inbound_suppressed', JSON.stringify({ reason: 'session_waiting_or_paused_without_trigger', status }));
        return true;
      }
      const activeSession = { ...session, last_inbound_at: timestamp, last_inbound_message_id: messageId, status: 'active', consecutive_replies: count };
      if (countRequested) {
        const countToken = sessionToken(activeSession);
        try {
          const apiNow = getApi();
          if (apiNow && inboundTokens.get(recipientId) === countToken) {
            await sendMessage(apiNow, Array.from({ length: 10 }, (_, i) => String(i + 1)).join(', '), threadId, recipientId, countToken);
            await db.query("UPDATE jaiden_dm_sessions SET status='waiting',last_outbound_at=$1,consecutive_replies=0,updated_at=$1 WHERE recipient_id=$2 AND status='active' AND opted_out_at IS NULL AND last_inbound_at=$3 AND last_inbound_message_id IS NOT DISTINCT FROM $4",
              [now(), recipientId, timestamp, messageId]);
            invalidateRecipient(recipientId);
          }
        } catch (error) {
          log.warn && log.warn('[JAIDEN-DM] Count response failed safely:', error && (error.message || error));
        }
        return true;
      }
      if (count >= settings.max_consecutive_banters && !shouldResume) {
        await db.query("UPDATE jaiden_dm_sessions SET status='waiting',updated_at=$1 WHERE recipient_id=$2 AND opted_out_at IS NULL", [now(), recipientId]);
        return true;
      }
      log.info && log.info('[JAIDEN-PM-DIAG] reply_pipeline_started', JSON.stringify({ recipientPresent: true, status: nextStatus, triggerMatched, shouldResume }));
      diagnostics.lastInboundOutcome = 'accepted_for_reply_pipeline';
      void sendForSession(activeSession).catch(error => { diagnostics.lastSendOutcome = 'failed'; diagnostics.lastSendReason = String(error && (error.message || error)).slice(0, 240); log.warn && log.warn('[JAIDEN-PM-DIAG] reply_pipeline_failed', diagnostics.lastSendReason); });
      return true;
    } catch (error) {
      diagnostics.lastInboundOutcome = 'handler_error';
      diagnostics.lastInboundReason = String(error && (error.message || error)).slice(0, 240);
      log.warn && log.warn('[JAIDEN-DM] Incoming DM handler failed safely:', error && (error.message || error));
      return false;
    }
  }

  function handleIncoming(api, event) {
    const recipientId = cleanId(event && event.senderID);
    if (!recipientId) return processIncoming(api, event);
    const previous = incomingChains.get(recipientId) || Promise.resolve();
    const tracked = previous.catch(() => {}).then(() => processIncoming(api, event));
    incomingChains.set(recipientId, tracked);
    return tracked.finally(() => {
      if (incomingChains.get(recipientId) === tracked) incomingChains.delete(recipientId);
    });
  }

  async function processSilence() {
    const settings = await getSettings();
    if (!settings.enabled || settings.reply_style !== 'jaiden') return;
    const cutoff = now() - 10 * 60 * 1000;
    const result = await db.query("SELECT * FROM jaiden_dm_sessions WHERE status IN ('active','waiting') AND opted_out_at IS NULL AND last_inbound_at IS NOT NULL AND follow_up_sent_for_inbound_at IS DISTINCT FROM last_inbound_at AND last_inbound_at <= $1", [cutoff]);
    for (const session of result.rows) {
      const id = String(session.recipient_id);
      const token = sessionToken(session);
      const api = getApi();
      if (!api || inboundTokens.get(id) !== token || session.opted_out_at) continue;
      const claimed = await db.query("UPDATE jaiden_dm_sessions SET follow_up_sent_for_inbound_at=last_inbound_at,updated_at=$1 WHERE recipient_id=$2 AND status IN ('active','waiting') AND opted_out_at IS NULL AND follow_up_sent_for_inbound_at IS DISTINCT FROM last_inbound_at AND last_inbound_at IS NOT DISTINCT FROM $3 RETURNING recipient_id", [now(), id, session.last_inbound_at]);
      if (!claimed.rows[0]) continue;
      suppressedRecipients.delete(id);
      countingRecipients.add(id);
      try {
        await sendMessage(api, 'Wag ka D.O., bibilang na ako.', session.thread_id, id, token);
        for (let number = 1; number <= 100; number += 1) {
          if (!featureEnabled || suppressedRecipients.has(id) || inboundTokens.get(id) !== token) break;
          await sendMessage(api, String(number), session.thread_id, id, token);
          if (number < 10) await new Promise(resolve => setTimeout(resolve, 2000));
        }
        if (inboundTokens.get(id) === token) {
          await db.query("UPDATE jaiden_dm_sessions SET status='waiting',last_outbound_at=$1,updated_at=$1 WHERE recipient_id=$2 AND status IN ('active','waiting') AND opted_out_at IS NULL AND last_inbound_at IS NOT DISTINCT FROM $3", [now(), id, session.last_inbound_at]);
          invalidateRecipient(id);
        }
      } catch (error) {
        log.warn && log.warn('[JAIDEN-DM] Silence follow-up/count failed safely:', error && (error.message || error));
      } finally {
        countingRecipients.delete(id);
      }
    }
  }

  function callApi(api, method, args, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const fn = api && api[method];
      if (typeof fn !== 'function') return reject(new Error('Messenger API method ' + method + ' is unavailable.'));
      let settled = false;
      const timer = setTimeout(() => finish(new Error(method + ' timed out.')), timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve(value ?? null);
      };
      try {
        const result = fn.call(api, ...args, (error, value) => finish(error, value));
        if (result && typeof result.then === 'function') result.then(value => finish(null, value), error => finish(error));
        else if (result !== undefined && fn.length <= args.length) finish(null, result);
        else if (Array.isArray(result)) finish(null, result);
      } catch (error) { finish(error); }
    });
  }

  function rowId(row) {
    if (typeof row === 'string' || typeof row === 'number') return cleanId(row);
    return cleanId(row && (row.threadID || row.threadId || row.thread_id || row.id || row.userID || row.userId || row.uid));
  }

  function displayName(row) {
    if (!row || typeof row !== 'object') return '';
    const first = row.firstName || row.first_name || '';
    const last = row.lastName || row.last_name || '';
    return String(row.name || row.displayName || row.display_name || row.fullName || row.full_name || [first, last].filter(Boolean).join(' ') || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  }

  function rowsFrom(source) {
    if (Array.isArray(source)) return source;
    if (source && typeof source === 'object') return Object.entries(source).map(([id, value]) => value && typeof value === 'object' ? { id, ...value } : { id, name: value });
    return [];
  }

  async function listGroups() {
    const api = getApi();
    if (!api || typeof api.getThreadList !== 'function') return [];
    try {
      // ws3-fca getThreadList's third argument is a folder filter (INBOX,
      // ARCHIVED, PENDING, OTHER), not a ROOM/GROUP type filter. Passing ROOM/GROUP
      // causes ws3-fca 2.x to throw "utils.CustomError is not a constructor".
      const list = await callApi(api, 'getThreadList', [50, null, ['INBOX']]);
      const groups = [];
      for (const row of (list || [])) {
        const threadId = rowId(row);
        if (!threadId) continue;
        const participantSource = row.participantIDs || row.participantIds || row.participants || row.participantList || [];
        const participantCount = Array.isArray(participantSource) ? participantSource.length : Object.keys(participantSource || {}).length;
        const isGroup = row.isGroup === true || row.threadType === 'GROUP' || row.threadType === 'ROOM' || participantCount > 2;
        if (!isGroup) continue;
        const name = String(row.name || row.threadName || row.thread_name || 'Group').slice(0, 160);
        groupNameCache.set(threadId, name);
        groups.push({ thread_id: threadId, name, participant_count: participantCount });
      }
      return groups;
    } catch (error) {
      log.warn && log.warn('[JAIDEN-DM] Group list lookup failed:', error && (error.message || error));
      return [];
    }
  }

  async function listMembers(threadId) {
    const groupId = cleanId(threadId);
    if (!groupId) throw new Error('Select a valid group chat.');
    const groups = await listGroups();
    const group = groups.find(item => item.thread_id === groupId);
    if (!group) throw new Error('The selected group was not found in the current Messenger thread list.');
    const api = getApi();
    let info = null;
    try { info = await callApi(api, 'getThreadInfo', [groupId]); }
    catch (error) { log.warn && log.warn('[JAIDEN-DM] Group member detail lookup failed:', error && (error.message || error)); }
    const threadRow = (await callApi(api, 'getThreadList', [1000, null, []])).find(row => rowId(row) === groupId) || {};
    const ids = new Map();
    const addRows = source => {
      for (const row of rowsFrom(source)) {
        const id = rowId(row);
        if (!id) continue;
        const name = displayName(row) || (typeof row === 'string' ? '' : '');
        ids.set(id, { user_id: id, name: name || (ids.get(id) && ids.get(id).name) || '' });
      }
    };
    for (const source of [threadRow.participantIDs, threadRow.participantIds, threadRow.participants, threadRow.participantList, threadRow.participant_list, threadRow.userInfo,
      info && info.participantIDs, info && info.participantIds, info && info.participants, info && info.participantList, info && info.participant_list, info && info.userInfo]) addRows(source);
    const ownId = cleanId(typeof api.getCurrentUserID === 'function' ? api.getCurrentUserID() : '');
    ids.delete(ownId);
    const members = [];
    for (const item of [...ids.values()].slice(0, 200)) {
      let name = item.name;
      try {
        const resolved = await resolveTargetName(api, groupId, item.user_id, { savedName: name });
        name = typeof resolved === 'string' ? resolved : resolved && resolved.name || name;
      } catch (_) {}
      members.push({ user_id: item.user_id, name: String(name || 'Unknown member').slice(0, 120) });
    }
    return members.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function selectRecipient(input = {}) {
    await ensureSchema();
    const groupId = cleanId(input.thread_id || input.group_id);
    const recipientId = cleanId(input.recipient_id || input.user_id);
    if (!groupId || !recipientId) throw new Error('Select a group and a member first.');
    const members = await listMembers(groupId);
    const member = members.find(item => item.user_id === recipientId);
    if (!member) throw new Error('The selected member is not confirmed in that group.');
    const existing = await db.query("SELECT recipient_id,status,opted_out_at FROM jaiden_dm_sessions WHERE recipient_id=$1 LIMIT 1", [recipientId]);
    const previous = existing.rows[0];
    if (previous && (previous.opted_out_at || previous.status === 'opted_out')) throw new Error('This recipient has opted out. Dashboard selection cannot override opt-out.');
    const saved = await db.query("INSERT INTO jaiden_dm_sessions (recipient_id,thread_id,recipient_name,source_group_id,source_group_name,status,updated_at) VALUES ($1,$2,$3,$4,$5,'active',$6) ON CONFLICT (recipient_id) DO UPDATE SET recipient_name=COALESCE(NULLIF(EXCLUDED.recipient_name,''),jaiden_dm_sessions.recipient_name),source_group_id=EXCLUDED.source_group_id,source_group_name=EXCLUDED.source_group_name,status=CASE WHEN jaiden_dm_sessions.status = 'opted_out' THEN 'opted_out' ELSE 'active' END,updated_at=EXCLUDED.updated_at WHERE jaiden_dm_sessions.opted_out_at IS NULL RETURNING recipient_id,status", [recipientId, recipientId, member.name, groupId, groupsName(groupId), now()]);
    if (!saved.rows[0]) throw new Error('Recipient selection was not saved because opt-out is active.');
    return { ...saved.rows[0], recipient_name: member.name, source_group_id: groupId, source_group_name: groupsName(groupId), consent_required: false };
  }

  function groupsName(groupId) {
    return String(groupNameCache.get(groupId) || 'Selected group').slice(0, 160);
  }

  const groupNameCache = new Map();

  async function listSessions() {
    await ensureSchema();
    const result = await db.query("SELECT recipient_id,thread_id,recipient_name,source_group_id,source_group_name,status,opted_out_at,last_inbound_at,last_outbound_at,consecutive_replies,updated_at FROM jaiden_dm_sessions ORDER BY updated_at DESC LIMIT 100");
    return result.rows;
  }

  async function updateSessionAction(recipientId, action) {
    await ensureSchema();
    const id = cleanId(recipientId);
    if (!id) throw new Error('Invalid recipient ID.');
    const result = await db.query("SELECT recipient_id,status,opted_out_at FROM jaiden_dm_sessions WHERE recipient_id=$1 LIMIT 1", [id]);
    const session = result.rows[0];
    if (!session) throw new Error('Recipient session records could not be located.');
    if (session.opted_out_at || session.status === 'opted_out') throw new Error('This recipient opted out. Dashboard actions cannot override opt-out.');
    let status;
    if (action === 'stop') status = 'stopped';
    else if (action === 'pause') status = 'paused';
    else if (action === 'start' || action === 'resume') {
      const settings = await getSettings();
      if (!settings.enabled || settings.reply_style !== 'jaiden') throw new Error('Enable Jaiden DM Banat and select Jaiden reply style first.');
      status = 'active';
    } else throw new Error('Unsupported session action.');
    if (status === 'active') suppressedRecipients.delete(id); else invalidateRecipient(id);
    await db.query("UPDATE jaiden_dm_sessions SET status=$1,consecutive_replies=CASE WHEN $1='active' THEN 0 ELSE consecutive_replies END,follow_up_sent_for_inbound_at=CASE WHEN $1='active' THEN NULL ELSE follow_up_sent_for_inbound_at END,updated_at=$2 WHERE recipient_id=$3 AND opted_out_at IS NULL", [status, now(), id]);
    return { recipient_id: id, status };
  }

  async function removeRecipient(recipientId) {
    await ensureSchema();
    const id = cleanId(recipientId);
    if (!id) throw new Error('Invalid recipient ID.');
    const result = await db.query(
      "DELETE FROM jaiden_dm_sessions WHERE recipient_id=$1 AND opted_out_at IS NULL AND status <> 'opted_out' RETURNING recipient_id",
      [id]
    );
    if (!result.rows[0]) throw new Error('Recipient could not be removed. It may not exist or may have an active opt-out record.');
    invalidateRecipient(id);
    suppressedRecipients.delete(id);
    return { recipient_id: id, removed: true };
  }

  async function getDiagnostics() {
    const checkedAt = now();
    diagnostics.lastDiagnosticAt = checkedAt;
    const checks = {};
    let settings = null;
    try { settings = await getSettings(); checks.database = { ok: true }; }
    catch (error) { checks.database = { ok: false, reason: String(error && (error.message || error)).slice(0, 180) }; }
    let api = null;
    try { api = getApi(); checks.messenger = { ok: Boolean(api), connected: Boolean(api), reason: api ? null : 'Messenger API/listener is not ready' }; }
    catch (error) { checks.messenger = { ok: false, connected: false, reason: String(error && (error.message || error)).slice(0, 180) }; }
    checks.replyGenerator = { ok: typeof pickReply === 'function' };
    checks.targetNameResolver = { ok: typeof resolveTargetName === 'function' };
    checks.trafficSend = { ok: typeof sendViaTraffic === 'function' };
    let sessionCounts = { active: 0, waiting: 0, paused: 0, opted_out: 0, total: 0 };
    try {
      const result = await db.query("SELECT status, COUNT(*)::int AS count FROM jaiden_dm_sessions GROUP BY status");
      for (const row of result.rows || []) { const status = String(row.status || 'unknown'); const count = Number(row.count || 0); sessionCounts[status] = count; sessionCounts.total += count; }
      checks.sessions = { ok: true, counts: sessionCounts };
    } catch (error) { checks.sessions = { ok: false, reason: String(error && (error.message || error)).slice(0, 180) }; }
    const failed = Object.entries(checks).filter(([, value]) => !value.ok).map(([name]) => name);
    return { ok: failed.length === 0, status: failed.length ? 'degraded' : (settings && settings.enabled && settings.reply_style === 'jaiden' ? 'ready' : 'disabled'), checkedAt: new Date(checkedAt).toISOString(), uptimeMs: Math.max(0, checkedAt - diagnostics.startedAt), checks, settings: settings ? { enabled: settings.enabled, reply_style: settings.reply_style, triggerCount: settings.trigger_phrases.length } : null, activity: { ...diagnostics }, failedChecks: failed };
  }

  function registerRoutes(app, auth) {
    app.get('/api/dashboard/jaiden-dm/diagnostics', auth, async (_req, res) => {
      try { const report = await getDiagnostics(); return res.status(report.ok ? 200 : 503).json(report); }
      catch (error) { log.error && log.error('[JAIDEN-PM-DIAG] diagnostics_failed', String(error && (error.message || error)).slice(0, 240)); return res.status(503).json({ ok: false, status: 'error', error: 'JaidenPM diagnostics could not complete.' }); }
    });
    app.get('/api/dashboard/jaiden-dm/settings', auth, async (_req, res) => {
      try { return res.json({ ok: true, settings: await getSettings() }); }
      catch (error) { log.error && log.error('[JAIDEN-DM] Settings read failed:', error && (error.message || error)); return res.status(503).json({ ok: false, error: 'Jaiden DM settings are unavailable.' }); }
    });
    app.put('/api/dashboard/jaiden-dm/settings', auth, async (req, res) => {
      try { return res.json({ ok: true, settings: await saveSettings(req.body || {}) }); }
      catch (error) { return res.status(400).json({ ok: false, error: error && error.message || 'Invalid Jaiden DM settings.' }); }
    });
    app.get('/api/dashboard/jaiden-dm/groups', auth, async (_req, res) => {
      try { return res.json({ ok: true, groups: await listGroups() }); }
      catch (error) { log.warn && log.warn('[JAIDEN-DM] Group list failed:', error && (error.message || error)); return res.status(503).json({ ok: false, error: error && error.message || 'Messenger groups are unavailable.' }); }
    });
    app.get('/api/dashboard/jaiden-dm/groups/:threadId/members', auth, async (req, res) => {
      try { return res.json({ ok: true, members: await listMembers(req.params.threadId) }); }
      catch (error) { return res.status(400).json({ ok: false, error: error && error.message || 'Group members are unavailable.' }); }
    });
    app.delete('/api/dashboard/jaiden-dm/recipients/:recipientId', auth, async (req, res) => {
      try { return res.json({ ok: true, recipient: await removeRecipient(req.params.recipientId) }); }
      catch (error) { return res.status(400).json({ ok: false, error: error && error.message || 'Could not remove recipient.' }); }
    });
    app.post('/api/dashboard/jaiden-dm/recipients/select', auth, async (req, res) => {
      try { return res.json({ ok: true, recipient: await selectRecipient(req.body || {}) }); }
      catch (error) { return res.status(400).json({ ok: false, error: error && error.message || 'Could not select recipient.' }); }
    });
    app.get('/api/dashboard/jaiden-dm/sessions', auth, async (_req, res) => {
      try { return res.json({ ok: true, sessions: await listSessions() }); }
      catch (error) { log.error && log.error('[JAIDEN-DM] Session list failed:', error && (error.message || error)); return res.status(503).json({ ok: false, error: 'Jaiden DM sessions are unavailable.' }); }
    });
    app.post('/api/dashboard/jaiden-dm/sessions/:recipientId/:action', auth, async (req, res) => {
      try {
        if (!['start', 'pause', 'resume', 'stop'].includes(String(req.params.action || ''))) return res.status(400).json({ ok: false, error: 'Unsupported session action.' });
        return res.json({ ok: true, session: await updateSessionAction(req.params.recipientId, req.params.action) });
      } catch (error) { return res.status(400).json({ ok: false, error: error && error.message || 'Could not update DM session.' }); }
    });
  }

  async function initialize() {
    await ensureSchema();
    const settings = await getSettings();
    featureEnabled = settings.enabled && settings.reply_style === 'jaiden';
    const existing = await db.query("SELECT recipient_id,status,opted_out_at,last_inbound_at,last_inbound_message_id FROM jaiden_dm_sessions");
    for (const row of existing.rows) {
      inboundTokens.set(String(row.recipient_id), String(row.last_inbound_at || '') + ':' + String(row.last_inbound_message_id || ''));
      if (row.status !== 'active' || row.opted_out_at) suppressedRecipients.add(String(row.recipient_id));
    }
    if (!scheduler) {
      scheduler = setInterval(() => { void processSilence().catch((error) => log.warn && log.warn('[JAIDEN-DM] Scheduler failed:', error && (error.message || error))); }, Math.max(5000, schedulerIntervalMs));
      if (typeof scheduler.unref === 'function') scheduler.unref();
    }
    if (!diagnosticsTimer) {
      diagnosticsTimer = setInterval(() => {
        void getDiagnostics().then(report => {
          const summary = { status: report.status, failedChecks: report.failedChecks, messengerConnected: Boolean(report.checks.messenger && report.checks.messenger.connected), inboundEvents: report.activity.inboundEvents, lastInboundOutcome: report.activity.lastInboundOutcome, lastSendOutcome: report.activity.lastSendOutcome };
          if (!report.ok || report.status === 'disabled') log.warn && log.warn('[JAIDEN-PM-DIAG] auto_health', JSON.stringify(summary));
          else log.info && log.info('[JAIDEN-PM-DIAG] auto_health', JSON.stringify(summary));
        }).catch(error => log.warn && log.warn('[JAIDEN-PM-DIAG] auto_health_failed', String(error && (error.message || error)).slice(0, 180)));
      }, 60000);
      if (typeof diagnosticsTimer.unref === 'function') diagnosticsTimer.unref();
    }
  }

  return { initialize, registerRoutes, handleIncoming, getSettings, getDiagnostics, saveSettings, listGroups, listMembers, selectRecipient, listSessions, updateSessionAction, processSilence };
}

module.exports = { DEFAULT_SETTINGS, normalizeSettings, normalizeText, isOptOut, matchesTrigger, createJaidenDmController };


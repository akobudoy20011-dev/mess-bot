'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_SETTINGS, normalizeSettings, isOptOut, matchesTrigger, createJaidenDmController } = require('../jaidenDm');

test('defaults match approved Jaiden DM settings', () => {
  assert.deepEqual(DEFAULT_SETTINGS, { enabled: true, follow_up_interval_minutes: 2, max_consecutive_banters: 4, reply_style: 'jaiden', silence_behavior: 'once', trigger_phrases: ['hi', 'hello', 'hey'] });
});

test('settings validate and normalize intervals, banter caps, and trigger phrases', () => {
  const settings = normalizeSettings({ follow_up_interval_minutes: 2, max_consecutive_banters: 3, trigger_phrases: [' hi ', 'HI', 'hello', '', 'hey there'] });
  assert.deepEqual(settings.trigger_phrases, ['hi', 'hello', 'hey there']);
  assert.throws(() => normalizeSettings({ follow_up_interval_minutes: 0 }), /interval/i);
  assert.throws(() => normalizeSettings({ follow_up_interval_minutes: 1441 }), /interval/i);
  assert.throws(() => normalizeSettings({ max_consecutive_banters: 11 }), /maximum/i);
  assert.throws(() => normalizeSettings({ reply_style: 'random' }), /reply style/i);
  assert.throws(() => normalizeSettings({ silence_behavior: 'repeat' }), /silence/i);
});

test('opt-out phrases remain explicit; activation phrases are not required', () => {
  assert.equal(isOptOut('STOP'), true);
  assert.equal(isOptOut("don't message me"), true);
  assert.equal(isOptOut('jaiden dm off'), true);
  assert.equal(isOptOut('stop laughing'), false);
});

test('custom triggers match exact phrases or phrase followed by content', () => {
  assert.equal(matchesTrigger('HI', ['hi', 'hello', 'hey']), true);
  assert.equal(matchesTrigger('hello there', ['hi', 'hello']), true);
  assert.equal(matchesTrigger('this is a high point', ['hi']), false);
  assert.equal(matchesTrigger('hey', []), false);
});

test('controller validates required adapters', () => {
  assert.throws(() => createJaidenDmController(), /db.query/);
});


function makeFakeDb() {
  const state = {
    settings: { enabled: true, follow_up_interval_seconds: 120, max_consecutive_banters: 4, reply_style: 'jaiden', silence_behavior: 'once', trigger_phrases: ['hi', 'hello', 'hey'] },
    sessions: new Map(),
  };
  return {
    state,
    async query(sql, params = []) {
      const q = String(sql).replace(/\s+/g, ' ').trim();
      if (q.startsWith('CREATE TABLE') || q.startsWith('ALTER TABLE') || q.startsWith('INSERT INTO jaiden_dm_config')) return { rows: [], rowCount: 0 };
      if (q.startsWith('SELECT enabled, follow_up_interval_seconds')) return { rows: [{ ...state.settings }] };
      if (q.startsWith('UPDATE jaiden_dm_config')) {
        Object.assign(state.settings, { enabled: params[0], follow_up_interval_seconds: params[1], max_consecutive_banters: params[2], reply_style: params[3], silence_behavior: params[4], trigger_phrases: JSON.parse(params[5]) });
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith("INSERT INTO jaiden_dm_sessions") && q.includes("VALUES ($1,$2,'opted_out'")) {
        const [recipientId, threadId, at] = params;
        state.sessions.set(recipientId, { ...(state.sessions.get(recipientId) || {}), recipient_id: recipientId, thread_id: threadId, status: 'opted_out', opted_out_at: at, consented_at: null, updated_at: at, consecutive_replies: 0 });
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith('INSERT INTO jaiden_dm_sessions') && q.includes('VALUES ($1,$2,$3,$4,NULL,$5,$6,0,NULL,$4)')) {
        const [recipientId, threadId, status, consentedAt, inboundAt, messageId] = params;
        state.sessions.set(recipientId, { ...(state.sessions.get(recipientId) || {}), recipient_id: recipientId, thread_id: threadId, status, consented_at: consentedAt, opted_out_at: null, last_inbound_at: inboundAt, last_inbound_message_id: messageId, follow_up_sent_for_inbound_at: null, consecutive_replies: 0, updated_at: consentedAt });
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith("INSERT INTO jaiden_dm_sessions (recipient_id,thread_id,recipient_name,status,opted_out_at,updated_at)")) {
        const [id, threadId, _name, status, _optOut, at] = params;
        if (!state.sessions.has(id)) state.sessions.set(id, { recipient_id: id, thread_id: threadId, status, opted_out_at: null, updated_at: at, consecutive_replies: 0 });
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith("SELECT * FROM jaiden_dm_sessions WHERE recipient_id=$1 AND status='active'")) {
        const row = state.sessions.get(params[0]);
        return { rows: row && row.status === 'active' && !row.opted_out_at ? [{ ...row }] : [] };
      }
      if (q.startsWith('SELECT recipient_id,status,opted_out_at FROM jaiden_dm_sessions WHERE recipient_id=$1 LIMIT 1')) {
        const row = state.sessions.get(params[0]);
        return { rows: row ? [{ recipient_id: row.recipient_id, status: row.status, opted_out_at: row.opted_out_at }] : [] };
      }
      if (q.startsWith('SELECT recipient_id,status,consented_at,opted_out_at FROM jaiden_dm_sessions WHERE recipient_id=$1 LIMIT 1')) {
        const row = state.sessions.get(params[0]);
        return { rows: row ? [{ recipient_id: row.recipient_id, status: row.status, consented_at: row.consented_at, opted_out_at: row.opted_out_at }] : [] };
      }
      if (q.startsWith("INSERT INTO jaiden_dm_sessions (recipient_id,thread_id,recipient_name,source_group_id,source_group_name,status,updated_at)")) {
        const [recipientId, threadId, recipientName, sourceGroupId, sourceGroupName, at] = params;
        const previous = state.sessions.get(recipientId);
        if (previous && previous.opted_out_at) return { rows: [] };
        const row = { ...(previous || {}), recipient_id: recipientId, thread_id: threadId, recipient_name: recipientName, source_group_id: sourceGroupId, source_group_name: sourceGroupName, status: previous && previous.status === 'opted_out' ? 'opted_out' : 'active', updated_at: at };
        state.sessions.set(recipientId, row);
        return { rows: [{ recipient_id: recipientId, status: row.status, consented_at: row.consented_at || null }] };
      }
      if (q.startsWith("INSERT INTO jaiden_dm_sessions (recipient_id,thread_id,recipient_name,status,opted_out_at,updated_at)")) { const [id, threadId, _name, status, _optOut, at] = params; if (!state.sessions.has(id)) state.sessions.set(id, { recipient_id: id, thread_id: threadId, status, opted_out_at: null, updated_at: at, consecutive_replies: 0 }); return { rows: [], rowCount: 1 }; }
      if (q.startsWith('SELECT * FROM jaiden_dm_sessions WHERE recipient_id=$1 LIMIT 1')) {
        const row = state.sessions.get(params[0]);
        return { rows: row ? [{ ...row }] : [] };
      }
      if (q.startsWith('UPDATE jaiden_dm_sessions SET last_inbound_at=')) {
        const [at, messageId, status, count, recipientId] = params;
        const row = state.sessions.get(recipientId);
        if (row && !row.opted_out_at) Object.assign(row, { last_inbound_at: at, last_inbound_message_id: messageId, follow_up_sent_for_inbound_at: null, status, consecutive_replies: count, updated_at: at });
        return { rows: [], rowCount: row ? 1 : 0 };
      }
      if (q.startsWith('UPDATE jaiden_dm_sessions SET last_outbound_at=$1, consecutive_replies=consecutive_replies+1')) {
        const [at, followUp, maximum, recipientId, inboundAt, messageId] = params;
        const row = state.sessions.get(recipientId);
        if (!row || row.status !== 'active' || row.opted_out_at || Number(row.last_inbound_at) !== Number(inboundAt) || (row.last_inbound_message_id || null) !== messageId) return { rows: [] };
        row.consecutive_replies = Number(row.consecutive_replies || 0) + 1;
        row.status = followUp || row.consecutive_replies >= maximum ? 'waiting' : 'active';
        row.last_outbound_at = at;
        row.updated_at = at;
        return { rows: [{ consecutive_replies: row.consecutive_replies }] };
      }
      if (q.startsWith('UPDATE jaiden_dm_sessions SET status=')) {
        const [status, at, recipientId] = params;
        const row = state.sessions.get(recipientId);
        if (row && !row.opted_out_at) Object.assign(row, { status, updated_at: at });
        return { rows: [], rowCount: row ? 1 : 0 };
      }
      if (q.startsWith('SELECT recipient_id,status,opted_out_at,last_inbound_at,last_inbound_message_id FROM jaiden_dm_sessions')) {
        return { rows: [...state.sessions.values()].map(row => ({ recipient_id: row.recipient_id, status: row.status, opted_out_at: row.opted_out_at, last_inbound_at: row.last_inbound_at, last_inbound_message_id: row.last_inbound_message_id })) };
      }
      throw new Error('Unexpected fake SQL: ' + q);
    },
  };
}

async function waitFor(predicate) {
  for (let i = 0; i < 30; i += 1) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('Condition did not become true in time');
}

function makeController(db, queued) {
  return createJaidenDmController({
    db,
    getApi: () => ({ getCurrentUserID: () => 'bot-account' }),
    resolveTargetName: async () => ({ name: 'Target' }),
    pickReply: (_threadId, name) => 'Jaiden says hi, ' + name,
    sendViaTraffic: (_api, text, threadId, callback, _replyTo, shouldSend) => queued.push({ text, threadId, callback, shouldSend }),
    log: { warn() {}, error() {} },
  });
}

test('active dashboard-selected recipient replies to a trigger without an activation command', async () => {
  const db = makeFakeDb();
  db.state.sessions.set('12345', { recipient_id: '12345', thread_id: '12345', recipient_name: 'Target', status: 'active', opted_out_at: null, last_inbound_at: null, last_inbound_message_id: null, consecutive_replies: 0 });
  const queued = [];
  const controller = makeController(db, queued);
  const event = (body, timestamp, messageID) => ({ type: 'message', threadID: '12345', senderID: '12345', body, timestamp, messageID });
  assert.equal(await controller.handleIncoming(null, event('hi', 1000, 'm1')), true);
  await waitFor(() => queued.length === 1);
  assert.equal(queued[0].shouldSend(), true);
  queued[0].callback(null, { messageID: 'sent-1' });
  await waitFor(() => db.state.sessions.get('12345').consecutive_replies === 1);
  assert.match(queued[0].text, /Target/);
});

test('extracts private-message text from nested Messenger payload variants', async () => {
  const db = makeFakeDb();
  db.state.sessions.set('12345', { recipient_id: '12345', thread_id: '12345', recipient_name: 'Target', status: 'active', opted_out_at: null, last_inbound_at: null, last_inbound_message_id: null, consecutive_replies: 0 });
  const queued = [];
  const controller = makeController(db, queued);
  const event = { type: 'message', threadID: '12345', senderID: '12345', message: { data: { text: 'hey' } }, timestamp: 3000, messageID: 'nested-private-1' };
  assert.equal(await controller.handleIncoming(null, event), true);
  await waitFor(() => queued.length === 1);
  assert.equal(queued[0].threadId, '12345');
});

test('accepts a private message keyed to the bot account but rejects group threads', async () => {
  const db = makeFakeDb();
  db.state.sessions.set('12345', { recipient_id: '12345', thread_id: '12345', recipient_name: 'Target', status: 'active', opted_out_at: null, last_inbound_at: null, last_inbound_message_id: null, consecutive_replies: 0 });
  const queued = [];
  const controller = makeController(db, queued);
  const privateEvent = { type: 'message', threadID: 'bot-account', senderID: '12345', body: 'hi', timestamp: 1000, messageID: 'private-1' };
  assert.equal(await controller.handleIncoming({ getCurrentUserID: () => 'bot-account' }, privateEvent), true);
  await waitFor(() => queued.length === 1);
  assert.equal(queued[0].threadId, '12345');

  const groupEvent = { type: 'message', threadID: 'group-999', senderID: '12345', body: 'hi', timestamp: 2000, messageID: 'group-1' };
  assert.equal(await controller.handleIncoming({ getCurrentUserID: () => 'bot-account' }, groupEvent), false);
  assert.equal(queued.length, 1);
});

test('accepts a DM when getThreadInfo explicitly identifies a direct thread but omits participant IDs', async () => {
  const db = makeFakeDb();
  db.state.sessions.set('12345', { recipient_id: '12345', thread_id: '12345', recipient_name: 'Target', status: 'active', opted_out_at: null, last_inbound_at: null, last_inbound_message_id: null, consecutive_replies: 0 });
  const queued = [];
  const controller = makeController(db, queued);
  const api = {
    getCurrentUserID: () => 'bot-account',
    getThreadInfo: (_threadId, callback) => callback(null, { isGroup: false }),
  };
  const event = { type: 'message', threadID: 'thread-key-987', senderID: '12345', body: 'hi', timestamp: 1500, messageID: 'direct-fallback-1' };

  assert.equal(await controller.handleIncoming(api, event), true);
  await waitFor(() => queued.length === 1);
  assert.equal(queued[0].threadId, '12345');
});

test('recipient picker activates only a verified group member', async () => {
  const db = makeFakeDb();
  const queued = [];
  const group = {
    threadID: 'group-1',
    threadName: 'Jaiden Test Group',
    threadType: 'GROUP',
    participantIDs: ['bot-account', 'member-1', 'member-2'],
    userInfo: {
      'member-1': { id: 'member-1', name: 'Alice Member' },
      'member-2': { id: 'member-2', name: 'Bob Member' },
    },
  };
  const api = {
    getCurrentUserID: () => 'bot-account',
    getThreadList: (_limit, _cursor, _tags, callback) => callback(null, [group]),
    getThreadInfo: (_threadId, callback) => callback(null, {
      participantIDs: group.participantIDs,
      userInfo: group.userInfo,
    }),
  };
  const controller = createJaidenDmController({
    db, getApi: () => api,
    resolveTargetName: async (_api, _threadId, _userId, options) => ({ name: options.savedName || 'Resolved Member' }),
    pickReply: () => 'unused',
    sendViaTraffic: (_api, text, threadId, callback) => queued.push({ text, threadId, callback }),
    log: { warn() {}, error() {} },
  });
  const groups = await controller.listGroups();
  assert.deepEqual(groups.map(row => row.thread_id), ['group-1']);
  const members = await controller.listMembers('group-1');
  assert.deepEqual(members.map(row => [row.user_id, row.name]), [['member-1', 'Alice Member'], ['member-2', 'Bob Member']]);
  await assert.rejects(controller.selectRecipient({ thread_id: 'group-1', recipient_id: 'not-a-member' }), /not confirmed/i);
  const selected = await controller.selectRecipient({ thread_id: 'group-1', recipient_id: 'member-1' });
  assert.equal(selected.status, 'active');
  assert.equal(selected.consent_required, false);
  assert.equal(db.state.sessions.get('member-1').status, 'active');
  assert.equal(queued.length, 0);
});

test('recipient picker cannot override a durable opt-out', async () => {
  const db = makeFakeDb();
  db.state.sessions.set('member-1', { recipient_id: 'member-1', thread_id: 'member-1', status: 'opted_out', opted_out_at: 1234, consented_at: null });
  const group = { threadID: 'group-1', threadName: 'Group', threadType: 'GROUP', participantIDs: ['bot-account', 'member-1'], userInfo: { 'member-1': { id: 'member-1', name: 'Alice' } } };
  const api = {
    getCurrentUserID: () => 'bot-account',
    getThreadList: (_limit, _cursor, _tags, callback) => callback(null, [group]),
    getThreadInfo: (_threadId, callback) => callback(null, { participantIDs: group.participantIDs, userInfo: group.userInfo }),
  };
  const controller = createJaidenDmController({ db, getApi: () => api, resolveTargetName: async (_a, _t, _u, opts) => ({ name: opts.savedName }), pickReply: () => 'unused', sendViaTraffic: () => assert.fail('must not send'), log: { warn() {}, error() {} } });
  await assert.rejects(controller.selectRecipient({ thread_id: 'group-1', recipient_id: 'member-1' }), /opted out/i);
  assert.equal(db.state.sessions.get('member-1').status, 'opted_out');
});

test('opt-out invalidates a pending queued Jaiden DM before it is sent', async () => {
  const db = makeFakeDb();
  db.state.sessions.set('54321', { recipient_id: '54321', thread_id: '54321', recipient_name: 'Target', status: 'active', opted_out_at: null, last_inbound_at: null, last_inbound_message_id: null, consecutive_replies: 0 });
  const queued = [];
  const controller = makeController(db, queued);
  const event = (body, timestamp, messageID) => ({ type: 'message', threadID: '54321', senderID: '54321', body, timestamp, messageID });
  await controller.handleIncoming(null, event('hi', 1000, 'm1'));
  await waitFor(() => queued.length === 1);
  assert.equal(queued[0].shouldSend(), true);
  await controller.handleIncoming(null, event('stop', 2000, 'm2'));
  assert.equal(db.state.sessions.get('54321').status, 'opted_out');
  assert.equal(queued[0].shouldSend(), false);
  const error = new Error('cancelled');
  error.code = 'ECLIPSE_SEND_CANCELLED';
  queued[0].callback(error);
  await new Promise(resolve => setImmediate(resolve));
});


test('recognizes nested ws3-fca direct-message flags while still rejecting nested group flags', async () => {
  const db = makeFakeDb();
  db.state.sessions.set('12345', { recipient_id: '12345', thread_id: '12345', recipient_name: 'Target', status: 'active', opted_out_at: null, last_inbound_at: null, last_inbound_message_id: null, consecutive_replies: 0 });
  const queued = [];
  const controller = makeController(db, queued);
  const api = {
    getCurrentUserID: () => 'bot-account',
    getThreadInfo: () => { throw new Error('thread lookup should not be needed for explicit event metadata'); },
  };
  const privateEvent = { type: 'message', threadID: 'thread-key-987', senderID: '12345', body: 'hi', message: { is_group: false }, timestamp: 4000, messageID: 'nested-direct-flag-1' };
  assert.equal(await controller.handleIncoming(api, privateEvent), true);
  await waitFor(() => queued.length === 1);
  assert.equal(queued[0].threadId, '12345');

  const groupEvent = { type: 'message', threadID: 'group-999', senderID: '12345', body: 'hi', data: { is_group: true }, timestamp: 5000, messageID: 'nested-group-flag-1' };
  assert.equal(await controller.handleIncoming(api, groupEvent), false);
  assert.equal(queued.length, 1);
});

test('rejects contradictory direct and group flags across event wrappers', async () => {
  const db = makeFakeDb();
  db.state.sessions.set('12345', { recipient_id: '12345', thread_id: '12345', recipient_name: 'Target', status: 'active', opted_out_at: null, last_inbound_at: null, last_inbound_message_id: null, consecutive_replies: 0 });
  const queued = [];
  const controller = makeController(db, queued);
  let threadLookupCalls = 0;
  const api = {
    getCurrentUserID: () => 'bot-account',
    getThreadInfo: () => { threadLookupCalls += 1; throw new Error('conflicting explicit flags must reject without thread lookup'); },
  };
  const contradictoryEvent = {
    type: 'message',
    threadID: 'thread-key-987',
    senderID: '12345',
    body: 'hi',
    isGroup: false,
    data: { is_group: true },
    timestamp: 6000,
    messageID: 'contradictory-group-flag-1',
  };
  assert.equal(await controller.handleIncoming(api, contradictoryEvent), false);
  assert.equal(queued.length, 0);
  assert.equal(threadLookupCalls, 0);
});

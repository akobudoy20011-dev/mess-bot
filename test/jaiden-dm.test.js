'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_SETTINGS, normalizeSettings, isOptIn, isOptOut, matchesTrigger, createJaidenDmController } = require('../jaidenDm');

test('defaults match approved Jaiden DM settings', () => {
  assert.deepEqual(DEFAULT_SETTINGS, { enabled: true, follow_up_interval_minutes: 2, max_consecutive_banters: 3, reply_style: 'jaiden', silence_behavior: 'once', trigger_phrases: ['hi', 'hello', 'hey'] });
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

test('opt-in and opt-out phrases are explicit', () => {
  assert.equal(isOptIn(' JAIDEN DM ON '), true);
  assert.equal(isOptIn('start jaiden dm'), true);
  assert.equal(isOptIn('hi'), false);
  assert.equal(isOptOut('STOP'), true);
  assert.equal(isOptOut("don't message me"), true);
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

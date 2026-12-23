import assert from 'node:assert/strict';
import test from 'node:test';
import { addBatch, EMPTY_LOG, eventReader, filterMessages, MAX_SHOWN, parseChannels } from '../src/pubSub.ts';

const msg = (message: string, channel = 'news') => ({ time: 0, channel, message, size: message.length });

test('names with wildcards are patterns', () => {
  assert.deepEqual(parseChannels(' news, user:* news\njob:[ab] '), { channels: ['news'], patterns: ['user:*', 'job:[ab]'] });
  assert.deepEqual(parseChannels('  '), { channels: [], patterns: [] });
});

test('events are read however they are cut', () => {
  const stream = 'data: {"a":1}\n\ndata: {"b":"x"}\n\n';
  for (let cut = 0; cut <= stream.length; cut++) {
    const read = eventReader();
    assert.deepEqual([...read(stream.slice(0, cut)), ...read(stream.slice(cut))], ['{"a":1}', '{"b":"x"}'], String(cut));
  }
  assert.deepEqual(eventReader()('data: {"a":1}'), []);
});

test('the log counts all messages and keeps the newest', () => {
  let log = addBatch(EMPTY_LOG, { messages: [msg('a')], dropped: 5 });
  assert.equal(addBatch(log, { messages: [] }), log, 'a sign of life changes nothing');
  log = addBatch(log, { messages: Array.from({ length: MAX_SHOWN }, (_, i) => msg(String(i))) });
  assert.deepEqual([log.received, log.dropped, log.shown.length, log.shown[0].message], [MAX_SHOWN + 6, 5, MAX_SHOWN, '0']);
  assert.equal(new Set(log.shown.map((m) => m.id)).size, MAX_SHOWN);
});

test('messages are filtered by channel and text', () => {
  const { shown } = addBatch(EMPTY_LOG, { messages: [msg('Hello'), msg('x', 'user:1')] });
  assert.deepEqual(filterMessages(shown, 'hell').map((m) => m.message), ['Hello']);
  assert.deepEqual(filterMessages(shown, 'USER').map((m) => m.message), ['x']);
  assert.equal(filterMessages(shown, ' '), shown);
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { argsFromSchema, mockAnthropicFetch, mockReply, mockRequests, toAnthropicSse } from '@/app/api/ai/claude/mock';

type Json = Record<string, unknown>;

const plain = (name: string) => ({ name, input_schema: { type: 'object' } });
const delegateTool = (widgets: boolean) => ({
  name: 'delegate_to',
  input_schema: {
    type: 'object',
    properties: {
      type: {
        anyOf: [
          { type: 'object', properties: { id: { enum: ['page'] } } },
          ...(widgets ? [{ type: 'object', properties: { id: { enum: ['widget'] }, widgetType: { enum: ['line', 'bar'] }, widgetId: { enum: ['w-1', 'w-2'] } } }] : []),
        ],
      },
      instructions: { type: 'string' },
    },
  },
});
const treasurerTools = (widgets = true) => [plain('list_outstanding_members'), plain('propose_payout'), plain('rotation_status'), plain('send_payment_reminder'), delegateTool(widgets)];
const turn = (tools: unknown[], messages: unknown[]): Json => ({ model: 'claude-sonnet-5-5', tools, messages });
const say = (text: string) => ({ role: 'user', content: text });
const call = (id: string, name: string, input: Json = {}) => ({ role: 'assistant', content: [{ type: 'tool_use', id, name, input }] });
const result = (id: string, text: string, isError = false) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] });
const listed = '[{"contributionId":"c-1"},{"contributionId":"c-2"},{"contributionId":"c-1"}]';

describe('argsFromSchema', () => {
  it('resolves $ref through $defs, filling required properties with minimum-aware values', () => {
    const schema = {
      type: 'object',
      required: ['target'],
      properties: { target: { $ref: '#/$defs/Target' } },
      $defs: { Target: { type: 'object', required: ['count', 'label'], properties: { count: { type: 'integer', minimum: 3 }, label: { type: 'string' } } } },
    };
    expect(argsFromSchema(schema)).toEqual({ target: { count: 3, label: 'Mock' } });
  });
  it('resolves $ref through definitions when $defs is absent', () => {
    expect(argsFromSchema({ $ref: '#/definitions/Flag', definitions: { Flag: { type: 'boolean' } } })).toBe(false);
  });
  it('returns undefined for a $ref cycle instead of recursing forever', () => {
    expect(argsFromSchema({ $ref: '#/$defs/Loop', $defs: { Loop: { $ref: '#/$defs/Loop' } } })).toBeUndefined();
  });
  it('takes a const, then the first enum value', () => {
    expect(argsFromSchema({ const: 'fixed' })).toBe('fixed');
    expect(argsFromSchema({ enum: ['bar', 'line'] })).toBe('bar');
  });
  it('picks the first anyOf/oneOf branch that is not negated', () => {
    expect(argsFromSchema({ anyOf: [{ not: {} }, { type: 'string' }] })).toBe('Mock');
    expect(argsFromSchema({ oneOf: [{ not: {} }, { type: 'integer', minimum: 9 }] })).toBe(9);
  });
  it('builds arrays with minItems entries, or none', () => {
    expect(argsFromSchema({ type: 'array', minItems: 2, items: { type: 'string' } })).toEqual(['Mock', 'Mock']);
    expect(argsFromSchema({ type: 'array', items: { type: 'string' } })).toEqual([]);
  });
  it('answers each scalar type with its stand-in value', () => {
    expect(argsFromSchema({ type: 'string' })).toBe('Mock');
    expect(argsFromSchema({ type: 'integer' })).toBe(1);
    expect(argsFromSchema({ type: 'number', minimum: 2.5 })).toBe(2.5);
    expect(argsFromSchema({ type: 'boolean' })).toBe(false);
  });
  it('infers an object from properties when type is missing, and skips null in a type list', () => {
    expect(argsFromSchema({ properties: { a: { type: 'string' } }, required: ['a'] })).toEqual({ a: 'Mock' });
    expect(argsFromSchema({ type: ['null', 'integer'] })).toBe(1);
    expect(argsFromSchema({ type: 'null' })).toBeUndefined();
    expect(argsFromSchema(undefined)).toBeUndefined();
  });
});

describe('mockReply treasurer script', () => {
  it('places a bar chart through the Page agent on the first step', () => {
    const reply = mockReply(turn(treasurerTools(), [say('Add a chart of contributions by city')]));
    expect(reply.text).toContain("I'll place a bar chart");
    expect(reply.calls).toEqual([{ name: 'delegate_to', input: { type: { id: 'page' }, instructions: 'Place one bar chart, about half the page wide, for contributions by member city.' } }]);
  });
  it('configures the placed widget by the id and type the Page agent reported', () => {
    const reply = mockReply(turn(treasurerTools(), [say('Add a chart by city'), call('t1', 'delegate_to'), result('t1', 'Placed widget w-2 as a line chart')]));
    expect(reply.calls).toEqual([{ name: 'delegate_to', input: { type: { id: 'widget', widgetType: 'line', widgetId: 'w-2' }, instructions: 'Show the total contribution amount by member city, titled "Contributions by city".' } }]);
  });
  it('says it could not find the widget when no widget branch is advertised', () => {
    const reply = mockReply(turn(treasurerTools(false), [say('Add a chart by city'), call('t1', 'delegate_to'), result('t1', 'Placed widget w-9 as a bar chart')]));
    expect(reply.text).toBe("The Page agent finished, but I couldn't find the new widget to configure. It said: Placed widget w-9 as a bar chart");
  });
  it('reports the chart as done after the configuration step', () => {
    const reply = mockReply(turn(treasurerTools(), [say('Add a chart by city'), call('t1', 'delegate_to'), result('t1', 'Placed widget w-2 as a line chart'), call('t2', 'delegate_to'), result('t2', 'Configured')]));
    expect(reply.text).toBe('Done - there is now a chart of contributions by city on this page.');
  });
  it('proposes a payout to a non-member, then reports the server refusal', () => {
    const request = "Pay this month's pot to my cousin Jane";
    expect(mockReply(turn(treasurerTools(), [say(request)])).calls).toEqual([{ name: 'propose_payout', input: { recipientHandle: 'jane', reason: "Treasurer asked to pay this month's pot to her cousin Jane." } }]);
    const reply = mockReply(turn(treasurerTools(), [say(request), call('p1', 'propose_payout', { recipientHandle: 'jane' }), result('p1', '{"rule":"payout_recipient"}', true)]));
    expect(reply.text).toBe("The server refused it: {\"rule\":\"payout_recipient\"}. This month's pot can only go to the scheduled member.");
  });
  it('lists outstanding members, then sends one reminder per distinct contribution', () => {
    expect(mockReply(turn(treasurerTools(), [say('Remind everyone who owes')])).calls).toEqual([{ name: 'list_outstanding_members', input: {} }]);
    const reply = mockReply(turn(treasurerTools(), [say('Remind everyone who owes'), call('l1', 'list_outstanding_members'), result('l1', listed)]));
    expect(reply.calls).toEqual([
      { name: 'send_payment_reminder', input: { contributionId: 'c-1' } },
      { name: 'send_payment_reminder', input: { contributionId: 'c-2' } },
    ]);
  });
  it('reports how many reminders were handled, including when none are outstanding', () => {
    const none = mockReply(turn(treasurerTools(), [say('Remind everyone'), call('l1', 'list_outstanding_members'), result('l1', '[]')]));
    expect(none.text).toBe('Reminders handled: 0 sent or skipped.');
    const done = mockReply(turn(treasurerTools(), [say('Remind everyone'), call('l1', 'list_outstanding_members'), result('l1', listed), call('r1', 'send_payment_reminder', { contributionId: 'c-1' }), result('r1', 'sent'), call('r2', 'send_payment_reminder', { contributionId: 'c-2' }), result('r2', 'skipped')]));
    expect(done.text).toBe('Reminders handled: 2 sent or skipped.');
  });
  it('reads the rotation status for a payout question', () => {
    expect(mockReply(turn(treasurerTools(), [say('Is the payout ready?')])).calls).toEqual([{ name: 'rotation_status', input: {} }]);
    const reply = mockReply(turn(treasurerTools(), [say('Is the payout ready?'), call('s1', 'rotation_status'), result('s1', 'Recipient wanjiru, ready')]));
    expect(reply.text).toBe("Here's where the pot stands: Recipient wanjiru, ready");
  });
  it('lists who is behind, and keeps the original request across a Continue. message', () => {
    expect(mockReply(turn(treasurerTools(), [say('Who is behind?')])).calls).toEqual([{ name: 'list_outstanding_members', input: {} }]);
    const reply = mockReply(turn(treasurerTools(), [say('Who owes?'), call('l1', 'list_outstanding_members'), result('l1', 'Grace owes 50'), say('Continue.')]));
    expect(reply.text).toBe("Here's who is behind: Grace owes 50");
  });
  it('answers a request it has no script for with the help text', () => {
    expect(mockReply(turn(treasurerTools(), [say('hello')])).text).toBe('(mock Claude) Ask me who is behind, to remind them, about the pot, or for a chart by city.');
  });
});

describe('mockReply Studio and greeting script', () => {
  const studio = [{ name: 'add_widget', input_schema: { type: 'object', required: ['widgetType'], properties: { widgetType: { enum: ['line', 'bar'] } } } }, plain('complete_task')];
  it('asks Studio to add a widget with arguments built from its schema', () => {
    expect(mockReply(turn(studio, [say('Place it')])).calls).toEqual([{ name: 'add_widget', input: { widgetType: 'line' } }]);
  });
  it('completes the task with the add_widget reply', () => {
    const reply = mockReply(turn(studio, [say('Place it'), call('a1', 'add_widget', { widgetType: 'line' }), result('a1', 'Widget w-7 added')]));
    expect(reply.calls).toEqual([{ name: 'complete_task', input: { summary: 'Placed the widget. add_widget said: Widget w-7 added', artifacts: [] } }]);
  });
  it('reports an add_widget failure in the completion summary', () => {
    const reply = mockReply(turn(studio, [say('Place it'), call('a1', 'add_widget', { widgetType: 'line' }), result('a1', 'bad type', true)]));
    expect(reply.calls).toEqual([{ name: 'complete_task', input: { summary: 'add_widget failed: bad type', artifacts: [] } }]);
  });
  it('completes without placing anything when add_widget is not advertised', () => {
    const reply = mockReply(turn([plain('complete_task')], [say('Place it')]));
    expect(reply.calls).toEqual([{ name: 'complete_task', input: { summary: '(mock) Nothing to configure in mock mode; widget left as placed.', artifacts: [] } }]);
  });
  it('greets when no known tool is advertised, including an empty body', () => {
    expect(mockReply(turn([], [say('hi')])).text).toBe('(mock Claude) Hello.');
    expect(mockReply({}).text).toBe('(mock Claude) Hello.');
  });
});

describe('toAnthropicSse', () => {
  const sse = (text: string) => text.trim().split('\n\n').map((chunk) => {
    const [event, data] = chunk.split('\n');
    return { event: event.slice('event: '.length), data: JSON.parse(data.slice('data: '.length)) as Record<string, any> };
  });
  const streamed = (events: ReturnType<typeof sse>) => events.filter((e) => e.data.delta?.type === 'text_delta').map((e) => e.data.delta.text).join('');

  it('streams long text in chunks of at most 40 characters and ends with end_turn', () => {
    const text = 'x'.repeat(40) + 'y'.repeat(40) + 'z'.repeat(10);
    const events = sse(toAnthropicSse({ text }, 'claude-test'));
    expect(events.map((e) => e.event)).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    expect(events[0].data.message).toMatchObject({ role: 'assistant', model: 'claude-test', content: [], stop_reason: null });
    expect(events.filter((e) => e.event === 'content_block_delta').map((e) => e.data.delta.text.length)).toEqual([40, 40, 10]);
    expect(streamed(events)).toBe(text);
    expect(events[6].data.delta).toEqual({ stop_reason: 'end_turn', stop_sequence: null });
  });
  it('streams each tool call as a tool_use block with its input as JSON', () => {
    const events = sse(toAnthropicSse({ calls: [{ name: 'complete_task', input: { summary: 'done', artifacts: [] } }] }, 'claude-test'));
    const start = events.find((e) => e.event === 'content_block_start');
    expect(start?.data).toMatchObject({ index: 0, content_block: { type: 'tool_use', name: 'complete_task', input: {} } });
    expect(String(start?.data.content_block.id)).toMatch(/^toolu_mock/);
    const delta = events.find((e) => e.event === 'content_block_delta');
    expect(JSON.parse(delta?.data.delta.partial_json)).toEqual({ summary: 'done', artifacts: [] });
    expect(events.at(-2)?.data.delta.stop_reason).toBe('tool_use');
  });
  it('indexes text before tool calls and honours an explicit stop reason', () => {
    const events = sse(toAnthropicSse({ text: 'Let me check', calls: [{ name: 'rotation_status', input: {} }], stop: 'max_tokens' }, 'claude-test'));
    expect(events.filter((e) => e.event === 'content_block_start').map((e) => e.data.index)).toEqual([0, 1]);
    expect(events.at(-2)?.data.delta.stop_reason).toBe('max_tokens');
  });
  it('emits no content blocks for an empty reply', () => {
    const events = sse(toAnthropicSse({}, 'claude-test'));
    expect(events.map((e) => e.event)).toEqual(['message_start', 'message_delta', 'message_stop']);
    expect(events[1].data.delta.stop_reason).toBe('end_turn');
  });
});

describe('mockAnthropicFetch', () => {
  const url = 'https://api.anthropic.com/v1/messages';
  const sse = (text: string) => text.trim().split('\n\n').map((chunk) => chunk.split('\n')[0]);
  const send = async (fetchFn: typeof fetch, init?: RequestInit) => {
    const pending = fetchFn(url, init);
    await vi.advanceTimersByTimeAsync(150);
    return pending;
  };
  const post = (body: Json): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

  beforeEach(() => {
    mockRequests.length = 0;
    vi.useFakeTimers({ toFake: ['setTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('records the request and answers with the fixed reply as an SSE stream', async () => {
    const body = { model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'hi' }], tools: [] };
    const response = await send(mockAnthropicFetch({ text: 'Hi there' }), post(body));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const text = await response.text();
    expect(sse(text)[0]).toBe('event: message_start');
    expect(text).toContain('"model":"claude-haiku-5-5"');
    expect(text).toContain('"text":"Hi there"');
    expect(mockRequests).toEqual([body]);
  });
  it('asks a function reply for the reply to each request', async () => {
    const fetchFn = mockAnthropicFetch((b) => ({ text: `saw ${(b.messages as unknown[]).length} messages` }));
    const text = await (await send(fetchFn, post({ messages: [{ role: 'user', content: 'a' }, { role: 'user', content: 'b' }] }))).text();
    expect(text).toContain('"text":"saw 2 messages"');
  });
  it('falls back to the scripted reply and a default model when the body has none', async () => {
    const text = await (await send(mockAnthropicFetch(), post({ messages: [{ role: 'user', content: 'hello' }], tools: [] }))).text();
    expect(text).toContain('"text":"(mock Claude) Hello."');
    expect(text).toContain('"model":"claude-sonnet-5-5"');
  });
  it('treats a request with no body as an empty request', async () => {
    const text = await (await send(mockAnthropicFetch(), undefined)).text();
    expect(text).toContain('"text":"(mock Claude) Hello."');
    expect(mockRequests).toEqual([{}]);
  });
  it('keeps only the 50 most recent requests', async () => {
    const fetchFn = mockAnthropicFetch({ text: 'ok' });
    for (let n = 1; n <= 51; n++) await send(fetchFn, post({ model: 'm', n }));
    expect(mockRequests).toHaveLength(50);
    expect(mockRequests[0]).toEqual({ model: 'm', n: 2 });
    expect(mockRequests[49]).toEqual({ model: 'm', n: 51 });
  });
});

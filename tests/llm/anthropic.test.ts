import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.fn();

vi.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error {
    status?: number;
    headers?: Record<string, string>;
  }
  class RateLimitError extends APIError {}
  class Anthropic {
    static APIError = APIError;
    static RateLimitError = RateLimitError;
    messages = { create };
  }
  return { default: Anthropic };
});

const { createAnthropicProvider } = await import('../../src/llm/anthropic.js');

const thinking = { type: 'thinking', thinking: '', signature: 'sig-abc' };
const toolUse = { type: 'tool_use', id: 'tu_1', name: 'read_file', input: { path: 'a.ts' } };
const tools = [{ name: 'read_file', description: 'Read a file', input_schema: { type: 'object' } }];

function reply(content: unknown[], stop_reason = 'end_turn') {
  return { content, stop_reason, usage: { input_tokens: 10, output_tokens: 5 } };
}

describe('createAnthropicProvider', () => {
  beforeEach(() => {
    create.mockReset();
  });

  it('keeps thinking blocks opaque and sends them back unchanged', async () => {
    const provider = createAnthropicProvider({ apiKey: 'test-key' });

    create.mockResolvedValueOnce(reply([thinking, toolUse], 'tool_use'));
    const first = await provider.call({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      system: 'sys',
      tools,
      messages: [{ role: 'user', content: 'review' }],
    });

    expect(first.content[0]).toEqual({ type: 'opaque', raw: thinking });
    expect(first.content[1]).toMatchObject({ type: 'tool_use', id: 'tu_1' });

    create.mockResolvedValueOnce(reply([thinking, { type: 'text', text: '{"ok":true}' }]));
    const second = await provider.call({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      system: 'sys',
      tools,
      messages: [
        { role: 'user', content: 'review' },
        { role: 'assistant', content: first.content },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'x' }] },
      ],
    });

    const sent = create.mock.calls[1]![0];
    expect(sent.messages[1].content[0]).toEqual(thinking);
    expect(second.content.find((b) => b.type === 'text')).toEqual({
      type: 'text',
      text: '{"ok":true}',
    });
  });

  it('keeps tools declared and sets tool_choice none for a final answer', async () => {
    const provider = createAnthropicProvider({ apiKey: 'test-key' });
    create.mockResolvedValueOnce(reply([{ type: 'text', text: 'done' }]));

    await provider.call({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      system: 'sys',
      tools,
      toolChoice: 'none',
      messages: [{ role: 'user', content: 'review' }],
    });

    const sent = create.mock.calls[0]![0];
    expect(sent.tools).toHaveLength(1);
    expect(sent.tool_choice).toEqual({ type: 'none' });
  });

  it('raises max_tokens to leave room for thinking', async () => {
    const provider = createAnthropicProvider({ apiKey: 'test-key' });
    create.mockResolvedValueOnce(reply([{ type: 'text', text: 'done' }]));

    await provider.call({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      system: 'sys',
      messages: [{ role: 'user', content: 'review' }],
    });

    const sent = create.mock.calls[0]![0];
    expect(sent.max_tokens).toBe(16_000);
    expect(sent.tool_choice).toBeUndefined();
  });
});

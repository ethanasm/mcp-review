import Anthropic from '@anthropic-ai/sdk';
import type { Ora } from 'ora';
import { debug } from '../logger.js';
import type {
  ContentBlock,
  LLMProvider,
  LLMRequest,
  LLMResponse,
  ToolUseBlock,
} from './provider.js';

/** Max retries for rate-limit (429) errors. */
const MAX_RETRIES = 3;

/** Base delay in ms for exponential backoff on rate-limit errors. */
const RETRY_BASE_DELAY_MS = 30_000;

/**
 * Floor for max_tokens. Current Claude models think on every turn and the
 * thinking counts toward max_tokens, so the host's 4k text budget would cut
 * replies off.
 */
const MIN_MAX_TOKENS = 16_000;

export interface AnthropicProviderOptions {
  /** Optional spinner for user feedback during retries. */
  spinner?: Ora;
  /** API key. If not provided, reads from ANTHROPIC_API_KEY env var. */
  apiKey?: string;
}

/**
 * Anthropic provider — wraps the Anthropic SDK and implements LLMProvider.
 */
export function createAnthropicProvider(opts: AnthropicProviderOptions = {}): LLMProvider {
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error('Anthropic provider requires ANTHROPIC_API_KEY environment variable');
  }
  const client = new Anthropic({ apiKey });

  async function callWithRetry(
    params: Anthropic.MessageCreateParamsNonStreaming,
  ): Promise<Anthropic.Message> {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await client.messages.create(params);
      } catch (error) {
        const isRateLimit =
          error instanceof Anthropic.RateLimitError ||
          (error instanceof Anthropic.APIError && error.status === 429);

        if (!isRateLimit || attempt >= MAX_RETRIES) {
          throw error;
        }

        const retryAfter =
          error instanceof Anthropic.APIError ? error.headers?.['retry-after'] : undefined;
        const delaySec = retryAfter ? Number.parseInt(retryAfter, 10) : 0;
        const delayMs = delaySec > 0 ? delaySec * 1000 : RETRY_BASE_DELAY_MS * 2 ** attempt;

        debug(
          'llm',
          `Rate limited (429). Retry ${attempt + 1}/${MAX_RETRIES} in ${Math.round(delayMs / 1000)}s`,
        );

        if (opts.spinner) {
          opts.spinner.text = `Rate limited — retrying in ${Math.round(delayMs / 1000)}s...`;
        }

        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    throw new Error('Exhausted retries');
  }

  function normalizeResponse(msg: Anthropic.Message): LLMResponse {
    // The pinned SDK types only know text and tool_use; at runtime the API also
    // returns thinking blocks, which must go back unchanged on later turns.
    const content: ContentBlock[] = (msg.content as { type: string }[]).map((block) => {
      if (block.type === 'tool_use') {
        const toolUse = block as Anthropic.ToolUseBlock;
        return {
          type: 'tool_use' as const,
          id: toolUse.id,
          name: toolUse.name,
          input: toolUse.input as Record<string, unknown>,
        } satisfies ToolUseBlock;
      }
      if (block.type === 'text') {
        return { type: 'text' as const, text: (block as Anthropic.TextBlock).text };
      }
      return { type: 'opaque' as const, raw: block };
    });

    let stopReason: LLMResponse['stopReason'];
    switch (msg.stop_reason) {
      case 'tool_use':
        stopReason = 'tool_use';
        break;
      case 'end_turn':
        stopReason = 'end_turn';
        break;
      case 'max_tokens':
        stopReason = 'max_tokens';
        break;
      default:
        stopReason = 'unknown';
    }

    return {
      content,
      stopReason,
      usage: {
        inputTokens: msg.usage.input_tokens,
        outputTokens: msg.usage.output_tokens,
      },
    };
  }

  return {
    async call(request: LLMRequest): Promise<LLMResponse> {
      const tools: Anthropic.Tool[] | undefined = request.tools?.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.input_schema as Anthropic.Tool['input_schema'],
      }));

      const messages: Anthropic.MessageParam[] = request.messages.map((m) => {
        if (typeof m.content === 'string') {
          return { role: m.role, content: m.content };
        }
        // Array content — map ContentBlock[] or ToolResultContent[] to Anthropic format
        const blocks = m.content.map((block) => {
          if (block.type === 'tool_result') {
            return {
              type: 'tool_result' as const,
              tool_use_id: block.tool_use_id,
              content: block.content,
              is_error: block.is_error,
            };
          }
          if (block.type === 'tool_use') {
            return {
              type: 'tool_use' as const,
              id: block.id,
              name: block.name,
              input: block.input,
            };
          }
          if (block.type === 'opaque') {
            return block.raw;
          }
          return { type: 'text' as const, text: block.text };
        });
        return { role: m.role, content: blocks } as Anthropic.MessageParam;
      });

      const hasTools = tools !== undefined && tools.length > 0;
      const params = {
        model: request.model,
        max_tokens: Math.max(request.max_tokens, MIN_MAX_TOKENS),
        system: request.system,
        messages,
        ...(hasTools ? { tools } : {}),
        // `none` postdates the pinned SDK's ToolChoice type.
        ...(hasTools && request.toolChoice === 'none' ? { tool_choice: { type: 'none' } } : {}),
      } as Anthropic.MessageCreateParamsNonStreaming;

      const msg = await callWithRetry(params);
      return normalizeResponse(msg);
    },
  };
}

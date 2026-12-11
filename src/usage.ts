interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
}

export interface TurnRecord {
  turn: number;
  inputTokens: number;
  outputTokens: number;
  apiTimeMs: number;
  toolTimeMs: number;
  toolResultChars: number;
}

interface ModelPricing {
  inputPerMTok: number;
  outputPerMTok: number;
}

const MODEL_PRICING: Record<string, ModelPricing> = {
  'claude-sonnet-5-5': { inputPerMTok: 2, outputPerMTok: 10 },
  'claude-opus-5-5': { inputPerMTok: 4, outputPerMTok: 20 },
  // Prompts over 100K tokens bill at $0.50 / $2.50; the tracker only sees
  // cumulative totals, so this uses the base tier.
  'claude-haiku-5-5': { inputPerMTok: 0.1, outputPerMTok: 0.5 },
  'deepseek-chat': { inputPerMTok: 0.14, outputPerMTok: 0.28 },
  'kimi-k2.5': { inputPerMTok: 0.6, outputPerMTok: 3 },
  'qwen/qwen3-coder': { inputPerMTok: 0, outputPerMTok: 0 },
  'qwen/qwen3-coder:free': { inputPerMTok: 0, outputPerMTok: 0 },
};

const DEFAULT_PRICING: ModelPricing = { inputPerMTok: 1, outputPerMTok: 5 };

export interface UsageTracker {
  addUsage(inputTokens: number, outputTokens: number): void;
  addTurn(record: TurnRecord): void;
  getTurns(): TurnRecord[];
  getTotal(): TokenUsage;
  formatUsage(): string;
}

export function createUsageTracker(model: string): UsageTracker {
  const pricing = MODEL_PRICING[model] ?? DEFAULT_PRICING;
  let totalInput = 0;
  let totalOutput = 0;
  const turns: TurnRecord[] = [];

  function calculateCost(inputTokens: number, outputTokens: number): number {
    const inputCost = (inputTokens / 1_000_000) * pricing.inputPerMTok;
    const outputCost = (outputTokens / 1_000_000) * pricing.outputPerMTok;
    return inputCost + outputCost;
  }

  return {
    addUsage(inputTokens: number, outputTokens: number): void {
      totalInput += inputTokens;
      totalOutput += outputTokens;
    },

    addTurn(record: TurnRecord): void {
      turns.push(record);
    },

    getTurns(): TurnRecord[] {
      return [...turns];
    },

    getTotal(): TokenUsage {
      return {
        inputTokens: totalInput,
        outputTokens: totalOutput,
        estimatedCost: calculateCost(totalInput, totalOutput),
      };
    },

    formatUsage(): string {
      const total = this.getTotal();
      const inputFormatted = total.inputTokens.toLocaleString('en-US');
      const outputFormatted = total.outputTokens.toLocaleString('en-US');
      const costFormatted = `$${total.estimatedCost.toFixed(2)}`;
      return `Tokens: ${inputFormatted} in / ${outputFormatted} out | Estimated cost: ${costFormatted}`;
    },
  };
}

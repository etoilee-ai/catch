import type { BashOutput } from "@anthropic-ai/claude-agent-sdk/sdk-tools";

export type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | {
      type: "tool_result";
      tool_use_id: string;
      is_error?: boolean;
      exit_code?: number | null;
      content?: unknown;
    };
export type Event = {
  type: string;
  subtype?: string;
  tool_use_result?: unknown;
  model?: string;
  message?: { content?: Block[] | string };
  result?: string;
  is_error?: boolean;
  total_cost_usd?: number;
  num_turns?: number;
  duration_ms?: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  permission_denials?: unknown[];
};

// Claude can move a foreground command into the background after launch.
// Keep the tool request and its output but do not infer a successful exit.
export function blocks(event: Event): Block[] {
  const content = event.message?.content;
  if (!Array.isArray(content)) return [];
  const result = event.tool_use_result as Partial<BashOutput> | undefined;
  if (
    result?.backgroundTaskId ||
    result?.backgroundedByUser ||
    result?.timedOutAfterMs != null ||
    result?.interrupted
  )
    return content.map((block) => (block.type === "tool_result" ? { ...block, exit_code: null } : block));
  return content;
}

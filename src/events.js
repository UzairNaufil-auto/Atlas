import { EventEmitter } from 'node:events';

// Shared event bus. The agent emits; UIs (CLI now, orb later) listen.
//   'state'      -> 'idle' | 'thinking' | 'tool_running' | 'awaiting_approval'
//   'approval_request' -> { tool, summary, args }
//   'compact_start' / 'compact_end' -> { ok, messages?, error? }
//   'approval_result'  -> { tool, approved }
//   'tool_start' -> { id, name, args }
//   'tool_end'   -> { id, name, ok, error?, result }
//   'message'    -> { text }
//   'retry'      -> { seconds, attempt, error }
//   'plan'       -> { steps: [{ step, status }] }
//   'shell_start' / 'shell_output' / 'shell_end' -> { id, command | chunk | status }
export const bus = new EventEmitter();

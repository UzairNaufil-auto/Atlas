import { readTopic } from '../memory.js';

export const schema = {
  type: 'function',
  function: {
    name: 'read_memory',
    description: 'Open one memory topic listed under "Memory topics".',
    parameters: {
      type: 'object',
      properties: { topic: { type: 'string', description: 'Topic name from the list.' } },
      required: ['topic'],
    },
  },
};

export function handler({ topic }) {
  return readTopic(topic);
}

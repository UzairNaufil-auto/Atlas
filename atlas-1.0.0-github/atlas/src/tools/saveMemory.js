import { planSave, saveFact } from '../memory.js';

export const requiresApproval = true;

export const schema = {
  type: 'function',
  function: {
    name: 'save_memory',
    description:
      'Remember one lasting fact the user told you. The user must approve it. ' +
      'target: "user" (who they are), "preferences" (how they want replies), ' +
      '"soul" (who Atlas is to them), "topic" (details about a project, channel, site, etc.).',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['user', 'preferences', 'soul', 'topic'] },
        text: { type: 'string', description: 'The fact, as one short sentence.' },
        topic: { type: 'string', description: 'Topic name, required when target is "topic".' },
        description: { type: 'string', description: 'One line saying what the topic covers.' },
      },
      required: ['target', 'text'],
    },
  },
};

export function validate(args) {
  planSave(args);
}

export function describe(args) {
  const plan = planSave(args);
  return `REMEMBER in ${plan.label}:\n${plan.fact}`;
}

export function handler(args) {
  return saveFact(args);
}

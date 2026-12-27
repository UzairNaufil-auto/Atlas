// The task list you see in the side panel.
import { bus } from '../events.js';

const STATUS = ['todo', 'doing', 'done'];

export const schema = {
  type: 'function',
  function: {
    name: 'update_plan',
    description:
      'Show the user your plan for a task with three or more steps. Send the whole list each time, and update it as steps are finished.',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: { step: { type: 'string' }, status: { type: 'string', enum: STATUS } },
            required: ['step', 'status'],
          },
        },
      },
      required: ['steps'],
    },
  },
};

export function handler({ steps }) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 20) throw new Error('steps must be a list of 1 to 20');
  const clean = steps.map((s) => {
    if (typeof s?.step !== 'string' || !s.step.trim() || !STATUS.includes(s.status)) {
      throw new Error('each step needs "step" text and a status of todo, doing or done');
    }
    return { step: s.step.trim().slice(0, 200), status: s.status };
  });
  bus.emit('plan', { steps: clean });
  return `Plan shown: ${clean.filter((s) => s.status === 'done').length} of ${clean.length} done.`;
}

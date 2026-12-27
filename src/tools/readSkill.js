import { readSkill } from '../skills.js';

export const schema = {
  type: 'function',
  function: {
    name: 'read_skill',
    description: 'Open the instructions of a skill listed under "Skills the user added", or one of its other files.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Skill name from the list.' },
        file: { type: 'string', description: 'Optional: another file in the skill folder.' },
      },
      required: ['name'],
    },
  },
};

export function handler({ name, file }) {
  return readSkill(name, file);
}

import { cleanRelative, listSkills, saveSkill, skillSlug, SKILL_MAX } from '../skills.js';

export const requiresApproval = true;

export const schema = {
  type: 'function',
  function: {
    name: 'create_skill',
    description:
      'Save a new skill (or replace one) for Atlas. Use only when the user asks to create or change a skill. The user must approve.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short name, e.g. "code-review".' },
        description: { type: 'string', description: 'One line: what it does and when to use it.' },
        instructions: { type: 'string', description: 'The full steps to follow, in Markdown.' },
        files: {
          type: 'array',
          description: 'Optional supporting files: examples, templates, scripts.',
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, content: { type: 'string' } },
            required: ['path', 'content'],
          },
        },
      },
      required: ['name', 'description', 'instructions'],
    },
  },
};

const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim().slice(0, 200);
const build = ({ name, description, instructions }) =>
  `---\nname: ${skillSlug(name)}\ndescription: ${oneLine(description)}\n---\n\n${instructions.trim()}\n`;

export function validate(args) {
  const { name, description, instructions, files = [] } = args;
  if (!skillSlug(name)) throw new Error('name must contain letters or digits');
  if (typeof description !== 'string' || !description.trim()) throw new Error('description is required');
  if (typeof instructions !== 'string' || !instructions.trim()) throw new Error('instructions are required');
  if (build(args).length > SKILL_MAX) throw new Error(`instructions are too long (limit ${SKILL_MAX} characters)`);
  if (!Array.isArray(files) || files.length > 20) throw new Error('files must be a list of at most 20');
  for (const f of files) {
    if (typeof f?.content !== 'string' || f.content.length > 50000) throw new Error('each file needs text content under 50,000 characters');
    if (cleanRelative(f.path).toLowerCase() === 'skill.md') throw new Error('SKILL.md is written from "instructions"');
  }
}

// The approval card shows everything that will be saved.
export function describe(args) {
  const slug = skillSlug(args.name);
  const verb = listSkills().some((s) => s.name === slug) ? 'REPLACE' : 'CREATE';
  const extra = (args.files || []).map((f) => `\n\n=== ${cleanRelative(f.path)} ===\n${f.content}`).join('');
  return `${verb} THE SKILL "${slug}":\n${build(args)}${extra}`;
}

export function handler(args) {
  const slug = saveSkill({ name: args.name, text: build(args), extra: args.files || [] });
  return `Saved the skill "${slug}".`;
}

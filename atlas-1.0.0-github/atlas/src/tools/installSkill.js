import { inspectSkillFolder, listSkills, saveSkill } from '../skills.js';
import { resolveSafe } from './sandbox.js';

export const requiresApproval = true;

export const schema = {
  type: 'function',
  function: {
    name: 'install_skill',
    description:
      'Install a folder from the workspace (one with SKILL.md at its top) as a skill. Only when the user asks. The user must approve.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Folder path relative to the workspace.' } },
      required: ['path'],
    },
  },
};

export function validate({ path: p }) {
  inspectSkillFolder(resolveSafe(p));
}

export function describe({ path: p }) {
  const skill = inspectSkillFolder(resolveSafe(p));
  const verb = listSkills().some((s) => s.name === skill.name) ? 'REPLACE' : 'INSTALL';
  const preview = skill.text.length > 4000 ? `${skill.text.slice(0, 4000)}\n… (read the rest in the file)` : skill.text;
  return `${verb} THE SKILL "${skill.name}" FROM ${p}\nAtlas will follow these instructions.\n\nFILES:\n${skill.files.join('\n')}\n\n=== SKILL.md ===\n${preview}`;
}

export function handler({ path: p }) {
  return `Installed the skill "${saveSkill(inspectSkillFolder(resolveSafe(p)))}".`;
}

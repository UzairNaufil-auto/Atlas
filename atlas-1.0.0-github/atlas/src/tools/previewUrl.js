import { previewUrl } from '../preview.js';
import { resolveSafe } from './sandbox.js';

export const schema = {
  type: 'function',
  function: {
    name: 'preview_url',
    description:
      'Get a local http address for a file in the workspace. Use it to open a page in a browser tool; file:// addresses do not work there.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
};

export function handler({ path }) {
  resolveSafe(path);
  return previewUrl(path);
}

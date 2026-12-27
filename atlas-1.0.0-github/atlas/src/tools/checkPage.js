import { previewUrl } from '../preview.js';
import { resolveSafe } from './sandbox.js';

export const requiresApproval = true; // the page's scripts run and can reach the internet

export const schema = {
  type: 'function',
  function: {
    name: 'check_page',
    description:
      'Open an HTML file from the workspace in a hidden browser. Returns errors, broken links and files that did not load, ' +
      'plus screenshots (desktop top, middle, bottom and phone) that you can look at. The user must approve.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'HTML file, relative to the workspace' } }, required: ['path'] },
  },
};

export function validate({ path }) {
  if (!/\.html?$/i.test(path || '')) throw new Error('check_page needs an .html file.');
  resolveSafe(path);
}

export const describe = ({ path }) => `Open ${path} in a hidden browser and run its scripts`;

export async function handler({ path }, { checkPage, signal } = {}) {
  if (!checkPage) throw new Error('check_page only works in the Atlas window (npm run app).');
  return checkPage(await previewUrl(path), signal);
}

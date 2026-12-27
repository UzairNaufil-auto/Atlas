import * as readFile from './readFile.js';
import * as listDir from './listDir.js';
import * as writeFile from './writeFile.js';
import * as runShell from './runShell.js';
import * as saveMemory from './saveMemory.js';
import * as readMemory from './readMemory.js';
import * as webSearch from './webSearch.js';
import * as readWebpage from './readWebpage.js';
import * as readSkill from './readSkill.js';
import * as createSkill from './createSkill.js';
import * as installSkill from './installSkill.js';
import * as cloneRepo from './cloneRepo.js';
import * as editFile from './editFile.js';
import * as searchFiles from './searchFiles.js';
import * as updatePlan from './updatePlan.js';
import * as askUser from './askUser.js';
import * as previewUrl from './previewUrl.js';
import * as checkPage from './checkPage.js';

const tools = [readFile, listDir, writeFile, runShell, saveMemory, readMemory, webSearch, readWebpage, readSkill, createSkill, installSkill, cloneRepo, editFile, searchFiles, updatePlan, askUser, previewUrl, checkPage];

export const STOPPED_RESULT = 'Stopped by the user before it finished.';

export const schemas = tools.map((t) => t.schema);

const builtIn = Object.fromEntries(tools.map((t) => [t.schema.function.name, t]));
let byName = builtIn;

// Tools from MCP servers come and go while Atlas runs.
export function setExternalTools(extra) {
  byName = { ...Object.fromEntries(extra.map((t) => [t.schema.function.name, t])), ...builtIn };
  schemas.splice(tools.length, Infinity, ...extra.map((t) => t.schema));
}

// Runs one tool call. Never throws: errors are returned as text for the model.
// Tools marked requiresApproval are only run if `approve(request)` resolves true.
// With no `approve` function they are refused (fail closed).
// Returns { ok, content }.
export async function runTool(name, rawArgs, { approve, signal, askUser, checkPage } = {}) {
  const tool = byName[name];
  if (!tool) return { ok: false, content: `Error: unknown tool "${name}".` };

  let args;
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return { ok: false, content: 'Error: tool arguments were not valid JSON.' };
  }

  try {
    // Reject invalid or illegal calls before ever asking the user.
    if (tool.validate) await tool.validate(args);

    if (tool.requiresApproval && !tool.trusted?.()) {
      const request = { tool: name, summary: tool.describe(args), args };
      const approved = approve ? await approve(request) : false;
      if (!approved) {
        return {
          ok: false,
          content: 'The user denied this action. Do not retry it; ask what they want instead.',
        };
      }
    }

    // Never start something after Stop was pressed, even if it was approved.
    if (signal?.aborted) return { ok: false, content: STOPPED_RESULT };

    const out = await tool.handler(args, { signal, askUser, checkPage });
    if (out && typeof out === 'object') return { ok: true, content: String(out.text), images: out.images };
    return { ok: true, content: String(out) };
  } catch (err) {
    return { ok: false, content: `Error: ${err.message}` };
  }
}

// Per downstream session. Keep transport IDs, page data and backend errors out of diagnostics.
import { randomBytes } from 'node:crypto';
import { errorResult, textResult } from './shape.mjs';

export const SESSION_INFO_DEF = {
  name: 'browser_session_info',
  description: 'Check browser continuity without opening a page. A changed sessionLabel means a new MCP session. A changed generation means a browser reset.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

export function createSessionInfo() {
  const sessionLabel = 's-' + randomBytes(8).toString('hex');
  let context = 'fresh';
  let generation = 0;
  let lastReset = null;
  const snapshot = () => ({ sessionLabel, context, generation, lastReset });
  function reset(reason) {
    context = 'reset';
    generation++;
    lastReset = reason;
  }
  return {
    snapshot,
    used() { context = 'used'; },
    closed() { reset('browser_close'); },
    disconnected() { if (context === 'used') reset('backend_disconnected'); },
    report(args = {}) {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) {
        return errorResult('browser_session_info takes no arguments');
      }
      const info = snapshot();
      return textResult(JSON.stringify(info), { structuredContent: info });
    },
  };
}

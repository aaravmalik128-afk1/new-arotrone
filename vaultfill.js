// browser_vault: fill a stored credential into a page without the model ever seeing it.
//
// Arow already keeps passwords in its own vault (the pw dir) and already substitutes {{pw:NAME}}
// inside browser_type, so the value never enters a transcript. What was missing is a tool that does
// the fill directly: the model names the entry and the field, and gets back only what it typed where.
// This is the substance of the model-blind autofill without a second vault. Adapted from an
// MIT-licensed agent design; the copyright and permission text is kept in THIRD-PARTY-NOTICES.md.
import fs from 'node:fs';
import path from 'node:path';

const NAME = /^[a-z0-9_-]{1,30}$/;

// Names only. Values are never read here, so they cannot leak through a listing.
export function vaultNames(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => !/\.(addr|json|taken)$/.test(f) && NAME.test(f)).sort();
  } catch { return []; }
}

export function vaultHas(dir, name) {
  if (!NAME.test(String(name || ''))) return false;
  try { return fs.statSync(path.join(dir, String(name))).size > 0; } catch { return false; }
}

// Fill one or more fields from the vault. `fill` is injected (the browser typing path), so this stays
// testable without a browser, and the value is resolved inside the fill, never here.
export async function vaultFill(args = {}, deps = {}) {
  const { dir, fill } = deps;
  const action = String(args.action || 'fill');
  const names = vaultNames(dir);
  if (action === 'list') {
    return names.length ? 'vault entries (' + names.length + '): ' + names.join(', ') + '. Values are never shown; fill them with browser_vault action=fill.' : 'the vault is empty';
  }
  if (action === 'check') {
    const n = String(args.name || '');
    if (!NAME.test(n)) return 'error: name must be a-z, 0-9, _ or -';
    return vaultHas(dir, n) ? 'vault entry "' + n + '" exists (value not shown)' : 'no vault entry "' + n + '". Existing: ' + (names.join(', ') || '(none)');
  }
  if (action !== 'fill') return 'error: unknown action "' + action + '". Use list, check or fill.';
  if (typeof fill !== 'function') return 'error: the browser fill path is not available';

  const fields = Array.isArray(args.fields) && args.fields.length
    ? args.fields.map((f) => ({ target: String(f.target || f.selector || ''), name: String(f.name || f.entry || '') }))
    : [{ target: String(args.target || args.selector || ''), name: String(args.name || '') }];
  for (const f of fields) {
    if (!f.target) return 'error: every field needs a target (the input to type into)';
    if (!NAME.test(f.name)) return 'error: every field needs a vault entry name (a-z, 0-9, _ or -)';
    if (!vaultHas(dir, f.name)) return 'error: no vault entry "' + f.name + '". Existing: ' + (names.join(', ') || '(none)');
  }
  const done = [];
  for (const f of fields) {
    // the placeholder is resolved inside the browser typing path, so the value never comes back here
    const out = await fill({ target: f.target, text: '{{pw:' + f.name + '}}', submit: !!args.submit && f === fields[fields.length - 1] });
    const text = String(out || '');
    if (/^error/i.test(text)) return 'error: filling ' + f.target + ' from "' + f.name + '" failed: ' + text.slice(0, 140);
    if (text.includes('{{pw:')) return 'error: the fill did not resolve the vault entry for ' + f.target + '; the value may not have been typed';
    done.push(f.target + ' <- "' + f.name + '"');
  }
  return 'filled ' + done.length + ' field' + (done.length === 1 ? '' : 's') + ' from the vault: ' + done.join(', ') + '. The values were never shown to you and are not in this transcript.';
}

export const TOOLS_VAULT = [
  {
    type: 'function',
    function: {
      name: 'browser_vault',
      description: 'Fill a password kept in the hub vault into the page, without the value ever being shown to you. action=list shows entry names only, check verifies one exists, fill types it into a field (or several). Use it instead of asking him for a password or printing one.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'list, check or fill' },
          name: { type: 'string', description: 'Vault entry name' },
          target: { type: 'string', description: 'The input to type into, for a single field fill' },
          fields: { type: 'array', items: { type: 'object' }, description: 'Several fields: [{target, name}]' },
          submit: { type: 'boolean', description: 'Press Enter after the last field' },
        },
        required: ['action'],
      },
    },
  },
];
export const VAULT_TOOL_NAMES = new Set(['browser_vault']);

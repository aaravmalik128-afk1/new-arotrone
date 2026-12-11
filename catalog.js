// catalog: what this hub can actually run right now.
//
// The read side of the provider registry. The model can see which providers exist, which have a key,
// what each can do (tool calls, images), which model each is using, and what it would fall back to,
// before it picks one with `only` or a provider:model reference. Adapted from an MIT-licensed agent
// design; the copyright and permission text is kept in THIRD-PARTY-NOTICES.md.
import { listProviders, getProvider, fallbackModelsFor, WIRES } from './providers.js';

const lines = (arr) => arr.filter(Boolean).join('\n');

export function catalogTool(args = {}, ctx = {}) {
  const action = String(args.action || 'providers').toLowerCase();
  const stats = ctx.stats ? ctx.stats() : {};
  const provs = listProviders();
  if (action === 'providers' || action === 'list') {
    if (!provs.length) return 'no providers registered';
    return lines(provs.map((p) => {
      const key = (() => { try { return !!p.key(); } catch { return false; } })();
      const s = stats[p.id] || {};
      const caps = [p.caps.tools ? 'tools' : '', p.caps.vision ? 'vision' : ''].filter(Boolean).join('+') || 'text';
      return '- ' + p.id + (p.aliases.length ? ' (aka ' + p.aliases.join(', ') + ')' : '') + ': ' + p.wire + ', ' + caps + ', key ' + (key ? 'yes' : 'MISSING') + (s.model ? ', model ' + s.model : '') + (s.ok || s.fail ? ', ok ' + (s.ok || 0) + '/fail ' + (s.fail || 0) + (s.cooldown_s ? ', cooling ' + s.cooldown_s + 's' : '') : '');
    }));
  }
  if (action === 'models') {
    const id = String(args.provider || '').trim();
    if (!id) return lines(provs.map((p) => '- ' + p.id + ': ' + (stats[p.id]?.model || (fallbackModelsFor(p)[0] || 'not resolved yet')) + ' (fallback: ' + (fallbackModelsFor(p).join(', ') || 'none listed') + ')'));
    const p = getProvider(id);
    if (!p) return 'error: no provider named ' + id + '. Known: ' + provs.map((x) => x.id).join(', ');
    return p.id + ': current model ' + (stats[p.id]?.model || 'not resolved yet') + '\nfallback models: ' + (fallbackModelsFor(p).join(', ') || 'none listed') + '\nwire: ' + p.wire + ', tool calls: ' + (p.caps.tools ? 'yes' : 'no') + ', images: ' + (p.caps.vision ? 'yes' : 'no');
  }
  if (action === 'wires') return 'supported wire formats: ' + [...WIRES].join(', ');
  return 'error: unknown action "' + action + '". Use providers, models or wires.';
}

export const TOOLS_CATALOG = [
  {
    type: 'function',
    function: {
      name: 'manage_catalog',
      description: 'See which model providers this hub can use right now: whether each has a key, what it can do (tool calls, images), which model it is using, its fallback models and its recent health. Use it before choosing a provider for a hard task.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'providers (default), models (add provider for one), or wires' },
          provider: { type: 'string', description: 'Provider id or alias, for action=models' },
        },
        required: [],
      },
    },
  },
];
export const CATALOG_TOOL_NAMES = new Set(['manage_catalog']);

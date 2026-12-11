// clarify: ask the user a structured question, with buttons when the answer is a choice.
//
// Today Arow asks in plain prose and the answer is another message. On Telegram a question with
// buttons is one tap and cannot be misread. The tool records the pending question on the session;
// the channel (bot.js) renders it, and the tap comes back as an ordinary user message. Adapted from
// an MIT-licensed agent design; the copyright and permission text is kept in THIRD-PARTY-NOTICES.md.

const MAX_OPTIONS = 8;

export function clarifyTool(args = {}, session = null) {
  const question = String(args.question || args.q || '').trim();
  if (!question) return 'error: question is required';
  if (question.length > 600) return 'error: keep the question under 600 characters';
  let options = args.options ?? args.choices ?? [];
  if (typeof options === 'string') options = options.split(/\s*\|\s*|\s*,\s*/).filter(Boolean);
  if (!Array.isArray(options)) options = [];
  options = options.map((o) => String(o).trim()).filter(Boolean);
  if (options.length > MAX_OPTIONS) return 'error: at most ' + MAX_OPTIONS + ' options; give fewer, sharper choices';
  for (const o of options) if (o.length > 80) return 'error: each option must be under 80 characters: "' + o.slice(0, 40) + '..."';
  const pending = { question, options, asked_at: new Date().toISOString() };
  if (session) session.clarify = pending;
  // the model is told to stop and wait: the answer arrives as the next user message
  return options.length
    ? 'asked with ' + options.length + ' buttons. Stop here and wait: the answer will come as his next message.'
    : 'asked. Stop here and wait: the answer will come as his next message.';
}

// The channel takes the pending question once, so it is never asked twice.
export function takeClarify(session) {
  if (!session || !session.clarify) return null;
  const c = session.clarify; delete session.clarify; return c;
}

// Inline keyboard rows for a question, one option per row so long labels stay readable.
export function clarifyKeyboard(c) {
  if (!c || !c.options?.length) return null;
  return { inline_keyboard: c.options.map((o, i) => [{ text: String(o).slice(0, 64), callback_data: 'cl:' + i }]) };
}

// A tapped button becomes the user's answer text.
export function clarifyAnswer(c, data) {
  const m = /^cl:(\d+)$/.exec(String(data || ''));
  if (!m || !c || !c.options) return null;
  const i = Number(m[1]);
  return c.options[i] != null ? String(c.options[i]) : null;
}

export const TOOLS_CLARIFY = [
  {
    type: 'function',
    function: {
      name: 'clarify',
      description: 'Ask him a question when you genuinely need his decision, with up to 8 short options when it is a choice. On Telegram the options become buttons. Then stop and wait for his answer as the next message. Do not use it to ask permission for something he already asked for.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question, one or two sentences' },
          options: { type: 'array', items: { type: 'string' }, description: 'Short choices, each under 80 characters. Leave empty for a free-text answer.' },
        },
        required: ['question'],
      },
    },
  },
];
export const CLARIFY_TOOL_NAMES = new Set(['clarify']);

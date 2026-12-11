// Kanban: a board the agent can actually work, with the state the board needs.
//
// The inventory marked Hermes' kanban tools as not applicable because the tools without the board
// are dead weight. This is the board: cards with a status, comments, links between cards,
// attachments, a heartbeat and a review hand-off, kept in one durable JSON file next to the hub's
// other state. Adapted from an MIT-licensed agent design; the copyright and permission text is kept
// in THIRD-PARTY-NOTICES.md.
import fs from 'node:fs';
import path from 'node:path';

export const STATUSES = ['todo', 'doing', 'blocked', 'review', 'done'];
const FILE = () => path.join(process.env.HUB_DATA || '/home/container/data', 'hubmem', 'kanban.json');
const now = () => new Date().toISOString();

function read() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return { cards: Array.isArray(j.cards) ? j.cards : [] };
  } catch { return { cards: [] }; }
}
function write(board) {
  const f = FILE();
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(board, null, 1)); fs.renameSync(f + '.tmp', f); return true; }
  catch (e) { console.log('kanban save err', String(e.message).slice(0, 120)); return false; }
}
const nextId = (board) => { let n = 1; const ids = new Set(board.cards.map((c) => c.id)); while (ids.has('k' + n)) n++; return 'k' + n; };
const find = (board, id) => board.cards.find((c) => c.id === String(id || '').trim()) || null;
const oneLine = (s, n = 80) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

export function listCards(args = {}) {
  const board = read();
  const want = args.status ? String(args.status).trim() : '';
  if (want && !STATUSES.includes(want)) return 'error: status must be one of ' + STATUSES.join(', ');
  const cards = want ? board.cards.filter((c) => c.status === want) : board.cards;
  if (!cards.length) return want ? 'no cards in ' + want : 'the board is empty';
  return cards.map((c) => '#' + c.id + ' [' + c.status + '] ' + oneLine(c.title, 70) + (c.assignee ? ' (' + c.assignee + ')' : '') + (c.comments.length ? ' — ' + c.comments.length + ' comments' : '')).join('\n');
}

export function createCard(args = {}) {
  const title = String(args.title || '').trim();
  if (!title) return 'error: title is required';
  if (title.length > 200) return 'error: keep the title under 200 characters';
  const board = read();
  const card = {
    id: nextId(board), title, body: String(args.body || args.description || '').slice(0, 4000),
    status: 'todo', assignee: args.assignee ? String(args.assignee).slice(0, 60) : null,
    comments: [], links: [], attachments: [], review: null,
    created_at: now(), updated_at: now(), heartbeat_at: null,
  };
  board.cards.push(card);
  if (!write(board)) return 'error: could not save the board';
  return 'created #' + card.id + ': ' + oneLine(card.title, 80);
}

export function showCard(args = {}) {
  const board = read();
  const c = find(board, args.id);
  if (!c) return 'error: no card ' + (args.id || '(no id)');
  const lines = ['#' + c.id + ' [' + c.status + '] ' + c.title];
  if (c.assignee) lines.push('assignee: ' + c.assignee);
  if (c.body) lines.push('', c.body);
  if (c.links.length) lines.push('', 'links: ' + c.links.map((l) => l.type + ' #' + l.to).join(', '));
  if (c.attachments.length) lines.push('', 'attachments: ' + c.attachments.map((a) => a.name || a.url).join(', '));
  if (c.review) lines.push('', 'review: ' + c.review.state + (c.review.note ? ' — ' + oneLine(c.review.note, 120) : ''));
  if (c.comments.length) { lines.push('', 'comments:'); for (const cm of c.comments) lines.push('  ' + cm.at.slice(0, 16).replace('T', ' ') + ': ' + oneLine(cm.text, 200)); }
  lines.push('', 'created ' + c.created_at.slice(0, 16).replace('T', ' ') + ', updated ' + c.updated_at.slice(0, 16).replace('T', ' ') + (c.heartbeat_at ? ', heartbeat ' + c.heartbeat_at.slice(0, 16).replace('T', ' ') : ''));
  return lines.join('\n');
}

function mutate(args, fn) {
  const board = read();
  const c = find(board, args.id);
  if (!c) return 'error: no card ' + (args.id || '(no id)');
  const out = fn(c, board);
  if (typeof out === 'string' && out.startsWith('error:')) return out;
  c.updated_at = now();
  if (!write(board)) return 'error: could not save the board';
  return out;
}

export function commentCard(args = {}) {
  const text = String(args.text || args.comment || '').trim();
  if (!text) return 'error: text is required';
  return mutate(args, (c) => { c.comments.push({ at: now(), text: text.slice(0, 2000) }); return 'commented on #' + c.id; });
}

export function setStatus(args = {}, status, note) {
  return mutate(args, (c) => {
    const from = c.status;
    c.status = status;
    if (note) c.comments.push({ at: now(), text: String(note).slice(0, 1000) });
    return '#' + c.id + ': ' + from + ' -> ' + status;
  });
}

export function completeCard(args = {}) { return setStatus(args, 'done', args.note); }
export function blockCard(args = {}) {
  const reason = String(args.reason || args.note || '').trim();
  if (!reason) return 'error: a block needs a reason';
  return mutate(args, (c) => { c.status = 'blocked'; c.comments.push({ at: now(), text: 'blocked: ' + reason.slice(0, 1000) }); return '#' + c.id + ' blocked: ' + oneLine(reason, 100); });
}
export function unblockCard(args = {}) {
  return mutate(args, (c) => { if (c.status !== 'blocked') return 'error: #' + c.id + ' is ' + c.status + ', not blocked'; c.status = 'doing'; return '#' + c.id + ' unblocked, now doing'; });
}

export function linkCards(args = {}) {
  const from = String(args.id || '').trim();
  const to = String(args.to || args.target || '').trim();
  if (!to) return 'error: to is required';
  return mutate({ id: from }, (c, board) => {
    if (!find(board, to)) return 'error: no card ' + to;
    if (String(to) === c.id) return 'error: a card cannot link to itself';
    const type = String(args.type || 'relates').slice(0, 20);
    if (!c.links.some((l) => l.to === String(to) && l.type === type)) c.links.push({ to: String(to), type, at: now() });
    return '#' + c.id + ' ' + type + ' #' + to;
  });
}

export function heartbeatCard(args = {}) {
  return mutate(args, (c) => { c.heartbeat_at = now(); return '#' + c.id + ' heartbeat at ' + c.heartbeat_at.slice(11, 16); });
}

export function attachToCard(args = {}) {
  const name = String(args.name || args.path || args.url || '').trim();
  if (!name) return 'error: name, path or url is required';
  const isUrl = /^https?:\/\//i.test(name);
  return mutate(args, (c) => {
    c.attachments.push({ name: oneLine(name, 200), url: isUrl ? name : null, path: isUrl ? null : name, at: now() });
    return '#' + c.id + ' attached ' + oneLine(name, 80);
  });
}

export function listAttachments(args = {}) {
  const board = read();
  const c = find(board, args.id);
  if (!c) return 'error: no card ' + (args.id || '(no id)');
  if (!c.attachments.length) return '#' + c.id + ' has no attachments';
  return c.attachments.map((a) => '- ' + (a.name || a.url) + (a.url ? ' (link)' : ' (file)')).join('\n');
}

export function requestReview(args = {}) {
  return mutate(args, (c) => { c.status = 'review'; c.review = { state: 'requested', note: String(args.note || '').slice(0, 1000), at: now() }; return '#' + c.id + ' sent for review'; });
}
export function requestChanges(args = {}) {
  return mutate(args, (c) => { c.status = 'doing'; c.review = { state: 'changes_requested', note: String(args.note || '').slice(0, 1000), at: now() }; return '#' + c.id + ' changes requested, back to doing'; });
}

export const KANBAN_ACTIONS = {
  list: listCards, show: showCard, create: createCard, comment: commentCard, complete: completeCard,
  block: blockCard, unblock: unblockCard, link: linkCards, heartbeat: heartbeatCard,
  attach: attachToCard, attachments: listAttachments, request_review: requestReview, request_changes: requestChanges,
};

export function kanbanTool(args = {}) {
  const action = String(args.action || 'list').trim();
  const fn = KANBAN_ACTIONS[action];
  if (!fn) return 'error: unknown action "' + action + '". Use: ' + Object.keys(KANBAN_ACTIONS).join(', ');
  try { return fn(args); } catch (e) { return 'error: ' + String(e.message || 'failed').slice(0, 160); }
}

const cardIdProp = { type: 'string', description: 'Card id, e.g. k1' };
export const TOOLS_KANBAN = [
  {
    type: 'function',
    function: {
      name: 'kanban',
      description: 'The work board: cards with a status, comments, links, attachments and a review hand-off. action=list (status?), show (id), create (title, body?, assignee?), comment (id, text), block (id, reason), unblock (id), complete (id, note?), link (id, to, type?), heartbeat (id), attach (id, path or url), attachments (id), request_review (id, note?), request_changes (id, note?). Use it when work has several parts, or when he asks what is in progress.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'list, show, create, comment, block, unblock, complete, link, heartbeat, attach, attachments, request_review, request_changes' },
          id: cardIdProp,
          title: { type: 'string', description: 'Card title, for create' },
          body: { type: 'string', description: 'Card detail, for create' },
          assignee: { type: 'string', description: 'Who owns the card' },
          text: { type: 'string', description: 'Comment text' },
          note: { type: 'string', description: 'Note for complete, review or changes' },
          reason: { type: 'string', description: 'Why a card is blocked' },
          status: { type: 'string', description: 'Filter for list: ' + STATUSES.join(', ') },
          to: { type: 'string', description: 'The other card, for link' },
          type: { type: 'string', description: 'Link type: relates, blocks, parent' },
          path: { type: 'string', description: 'A file in the work dir to attach' },
          url: { type: 'string', description: 'A link to attach' },
          name: { type: 'string', description: 'Attachment name' },
        },
        required: ['action'],
      },
    },
  },
];
export const KANBAN_TOOL_NAMES = new Set(['kanban']);

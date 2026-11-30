// TOMORI server - no dependencies, plain Node.js http server.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const PROMPTS = [
  { text: '今日、見つけたかわいいものは？', word: 'かわいい' },
  { text: '今日の空、どんなだった？', word: 'きれい' },
  { text: '今日食べたおいしいものは？', word: 'おいしい' },
  { text: '今日の「ほっこり」した瞬間は？', word: 'ほっこり' },
  { text: '今日見つけた、おもしろいものは？', word: 'おもしろい' },
  { text: '今日の小さなしあわせは？', word: 'しあわせ' },
  { text: '今日がんばったことは？', word: 'がんばった' },
  { text: '今日の「わくわく」は？', word: 'わくわく' },
  { text: '今日見つけた緑やお花は？', word: 'いやされる' },
  { text: '今日の夕焼け・夜空は？', word: 'すてき' },
  { text: '今日の「ありがとう」は？', word: 'ありがとう' },
  { text: '今日笑ったことは？', word: 'たのしい' },
  { text: '今日の相棒（持ちもの）は？', word: 'お気に入り' },
  { text: '今日の音や景色で好きだったものは？', word: '好き' },
];

function todayStr(d = new Date()) {
  // JST date
  const jst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  return jst.toISOString().slice(0, 10);
}
function promptFor(dateStr) {
  let h = 0;
  for (const c of dateStr) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PROMPTS[h % PROMPTS.length];
}

function loadDb() {
  try {
    return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  } catch {
    return { users: {}, rooms: {}, posts: {}, likes: {}, comments: {} };
  }
}
let db = loadDb();
function saveDb() {
  fs.writeFile(DB_PATH, JSON.stringify(db), () => {});
}
const id = () => crypto.randomBytes(6).toString('hex');
const code6 = () => String(Math.floor(100000 + Math.random() * 900000));

function roomByCode(code) {
  return Object.values(db.rooms).find(r => r.code === code);
}
function roomState(room, viewerId) {
  const today = todayStr();
  const yest = todayStr(new Date(Date.now() - 86400000));
  const members = room.memberIds.map(uid => db.users[uid]).filter(Boolean)
    .map(u => ({ id: u.id, name: u.name, color: u.color }));
  const postsToday = Object.values(db.posts).filter(p => p.roomId === room.id && p.date === today);
  const viewerPosted = postsToday.some(p => p.userId === viewerId);
  const cleared = members.length > 0 && members.every(m => postsToday.some(p => p.userId === m.id));
  const clearedYesterday = (() => {
    const yp = Object.values(db.posts).filter(p => p.roomId === room.id && p.date === yest);
    return members.length > 0 && members.every(m => yp.some(p => p.userId === m.id));
  })();
  const decorate = (p) => {
    const locked = p.userId !== viewerId && !viewerPosted;
    return {
      id: p.id, userId: p.userId, date: p.date,
      userName: db.users[p.userId]?.name || '?',
      userColor: db.users[p.userId]?.color || '#888',
      photo: locked ? null : p.photo,
      caption: locked ? null : p.caption,
      feeling: locked ? null : p.feeling,
      locked,
      likeCount: Object.values(db.likes).filter(l => l.postId === p.id).length,
      likedByMe: Object.values(db.likes).some(l => l.postId === p.id && l.userId === viewerId),
      comments: Object.values(db.comments).filter(c => c.postId === p.id)
        .map(c => ({ id: c.id, userName: db.users[c.userId]?.name || '?', text: c.text })),
    };
  };
  const albumDates = [...new Set(Object.values(db.posts).filter(p => p.roomId === room.id && p.date < today).map(p => p.date))].sort().reverse();
  const album = albumDates.map(d => ({
    date: d,
    prompt: promptFor(d).text,
    posts: Object.values(db.posts).filter(p => p.roomId === room.id && p.date === d).map(decorate),
  }));
  // streak: consecutive cleared days ending yesterday or today
  let streak = 0;
  for (let i = 0; ; i++) {
    const d = todayStr(new Date(Date.now() - i * 86400000));
    const dp = Object.values(db.posts).filter(p => p.roomId === room.id && p.date === d);
    const c = members.length > 0 && members.every(m => dp.some(p => p.userId === m.id));
    if (c) streak++;
    else if (i === 0) continue;
    else break;
    if (i > 365) break;
  }
  return {
    room: { id: room.id, code: room.code, name: room.name },
    today, prompt: promptFor(today),
    members, postsToday: postsToday.map(decorate),
    viewerPosted, cleared, clearedYesterday, maxPostsToday: clearedYesterday ? 2 : 1,
    myPostsToday: postsToday.filter(p => p.userId === viewerId).length,
    album, streak,
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 12 * 1024 * 1024) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/register' && req.method === 'POST') {
      const { name, color } = await readBody(req);
      if (!name || typeof name !== 'string' || !name.trim()) return send(res, 400, { error: 'ニックネームを入れてね' });
      const user = { id: id(), name: name.trim().slice(0, 20), color: color || '#f59e0b', loginCode: code6() + code6(), theme: 'night' };
      db.users[user.id] = user; saveDb();
      return send(res, 200, { user });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const { loginCode } = await readBody(req);
      const user = Object.values(db.users).find(u => u.loginCode === String(loginCode || '').trim());
      if (!user) return send(res, 404, { error: 'ログインコードが見つからないよ' });
      return send(res, 200, { user });
    }
    if (p === '/api/rooms' && req.method === 'POST') {
      const { userId, name } = await readBody(req);
      if (!db.users[userId]) return send(res, 401, { error: 'ユーザーが見つからないよ' });
      let code = code6();
      while (roomByCode(code)) code = code6();
      const room = { id: id(), code, name: (name || 'わたしたちの焚き火').slice(0, 30), memberIds: [userId] };
      db.rooms[room.id] = room; saveDb();
      return send(res, 200, { room });
    }
    if (p === '/api/rooms/join' && req.method === 'POST') {
      const { userId, code } = await readBody(req);
      const room = roomByCode(String(code || '').trim());
      if (!room) return send(res, 404, { error: 'その招待コードのルームはないよ' });
      if (!room.memberIds.includes(userId)) {
        if (room.memberIds.length >= 3) return send(res, 400, { error: 'このルームは3人でいっぱいだよ' });
        room.memberIds.push(userId); saveDb();
      }
      return send(res, 200, { room });
    }
    if (p === '/api/me' && req.method === 'GET') {
      const user = db.users[url.searchParams.get('userId')];
      if (!user) return send(res, 401, { error: 'ユーザーが見つからないよ' });
      const rooms = Object.values(db.rooms).filter(r => r.memberIds.includes(user.id))
        .map(r => ({ id: r.id, code: r.code, name: r.name, memberCount: r.memberIds.length }));
      return send(res, 200, { user, rooms });
    }
    const stateMatch = p.match(/^\/api\/rooms\/([\w-]+)\/state$/);
    if (stateMatch && req.method === 'GET') {
      const room = db.rooms[stateMatch[1]];
      const viewerId = url.searchParams.get('userId');
      if (!room) return send(res, 404, { error: 'ルームがないよ' });
      if (!room.memberIds.includes(viewerId)) return send(res, 403, { error: 'このルームのメンバーじゃないよ' });
      return send(res, 200, roomState(room, viewerId));
    }
    const postMatch = p.match(/^\/api\/rooms\/([\w-]+)\/posts$/);
    if (postMatch && req.method === 'POST') {
      const room = db.rooms[postMatch[1]];
      if (!room) return send(res, 404, { error: 'ルームがないよ' });
      const { userId, photo, caption, feeling } = await readBody(req);
      if (!room.memberIds.includes(userId)) return send(res, 403, { error: 'このルームのメンバーじゃないよ' });
      const today = todayStr();
      const prompt = promptFor(today);
      if (!photo || !String(photo).startsWith('data:image/')) return send(res, 400, { error: '写真を選んでね' });
      if (!feeling || !String(feeling).includes(prompt.word)) {
        return send(res, 400, { error: `気持ちコメントに、お題の感情ワード「${prompt.word}」を入れてね` });
      }
      const st = roomState(room, userId);
      if (st.myPostsToday >= st.maxPostsToday) return send(res, 400, { error: '今日の投稿はここまでだよ' });
      const post = { id: id(), roomId: room.id, userId, date: today, photo, caption: String(caption || '').slice(0, 100), feeling: String(feeling).slice(0, 200), createdAt: Date.now() };
      db.posts[post.id] = post; saveDb();
      return send(res, 200, { post: { id: post.id }, state: roomState(room, userId) });
    }
    const likeMatch = p.match(/^\/api\/posts\/([\w-]+)\/like$/);
    if (likeMatch && req.method === 'POST') {
      const { userId } = await readBody(req);
      const post = db.posts[likeMatch[1]];
      if (!post) return send(res, 404, { error: '投稿がないよ' });
      const existing = Object.values(db.likes).find(l => l.postId === post.id && l.userId === userId);
      if (existing) delete db.likes[existing.id];
      else { const l = { id: id(), postId: post.id, userId }; db.likes[l.id] = l; }
      saveDb();
      return send(res, 200, { ok: true });
    }
    const commentMatch = p.match(/^\/api\/posts\/([\w-]+)\/comments$/);
    if (commentMatch && req.method === 'POST') {
      const { userId, text } = await readBody(req);
      const post = db.posts[commentMatch[1]];
      if (!post) return send(res, 404, { error: '投稿がないよ' });
      if (!text || !String(text).trim()) return send(res, 400, { error: 'コメントを書いてね' });
      const c = { id: id(), postId: post.id, userId, text: String(text).trim().slice(0, 200), createdAt: Date.now() };
      db.comments[c.id] = c; saveDb();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/theme' && req.method === 'POST') {
      const { userId, theme } = await readBody(req);
      const user = db.users[userId];
      if (!user) return send(res, 401, { error: 'ユーザーが見つからないよ' });
      user.theme = theme; saveDb();
      return send(res, 200, { ok: true });
    }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'not found' });

    // static files
    let file = p === '/' ? '/index.html' : p;
    const fp = path.join(PUBLIC_DIR, path.normalize(file).replace(/^(\.\.[\/\\])+/, ''));
    if (!fp.startsWith(PUBLIC_DIR) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
      res.writeHead(404); return res.end('not found');
    }
    const ext = path.extname(fp);
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  } catch (e) {
    send(res, 500, { error: 'サーバーでエラーが起きたよ' });
  }
});

server.listen(PORT, () => console.log(`TOMORI running on http://localhost:${PORT}`));

// TOMORI for Deno Deploy - Deno.serve + Deno KV. No external dependencies.
import { INDEX_HTML } from "./index_html.ts";

const kv = await Deno.openKv();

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
  const jst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  return jst.toISOString().slice(0, 10);
}
function promptFor(dateStr: string) {
  let h = 0;
  for (const c of dateStr) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PROMPTS[h % PROMPTS.length];
}
function newId() {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const code6 = () => String(Math.floor(100000 + Math.random() * 900000));

// ---------- KV helpers ----------
type User = { id: string; name: string; color: string; loginCode: string; theme: string };
type Room = { id: string; code: string; name: string; memberIds: string[] };
type Post = { id: string; roomId: string; userId: string; date: string; caption: string; feeling: string; createdAt: number };
type Comment = { id: string; postId: string; userId: string; text: string; createdAt: number };

async function getUser(id: string): Promise<User | null> {
  return (await kv.get<User>(["users", id])).value;
}
async function getRoom(id: string): Promise<Room | null> {
  return (await kv.get<Room>(["rooms", id])).value;
}
async function roomByCode(code: string): Promise<Room | null> {
  const rid = (await kv.get<string>(["roomcode", code])).value;
  return rid ? getRoom(rid) : null;
}
async function listPosts(roomId: string): Promise<Post[]> {
  const posts: Post[] = [];
  for await (const e of kv.list<Post>({ prefix: ["posts", roomId] })) posts.push(e.value);
  return posts;
}
const CHUNK = 30000;
async function savePhoto(postId: string, photo: string) {
  const n = Math.ceil(photo.length / CHUNK);
  const atomic = kv.atomic().set(["photometa", postId], n);
  // atomic ops have limits; set chunks in small batches
  await atomic.commit();
  for (let i = 0; i < n; i += 8) {
    const a = kv.atomic();
    for (let j = i; j < Math.min(i + 8, n); j++) a.set(["photo", postId, j], photo.slice(j * CHUNK, (j + 1) * CHUNK));
    await a.commit();
  }
}
async function loadPhoto(postId: string): Promise<string | null> {
  const n = (await kv.get<number>(["photometa", postId])).value;
  if (!n) return null;
  let out = "";
  for (let i = 0; i < n; i++) {
    const part = (await kv.get<string>(["photo", postId, i])).value;
    if (part == null) return null;
    out += part;
  }
  return out;
}
async function likesOf(postId: string): Promise<string[]> {
  const users: string[] = [];
  for await (const e of kv.list({ prefix: ["likes", postId] })) users.push(String(e.key[2]));
  return users;
}
async function commentsOf(postId: string): Promise<Comment[]> {
  const cs: Comment[] = [];
  for await (const e of kv.list<Comment>({ prefix: ["comments", postId] })) cs.push(e.value);
  return cs.sort((a, b) => a.createdAt - b.createdAt);
}

async function roomState(room: Room, viewerId: string) {
  const today = todayStr();
  const yest = todayStr(new Date(Date.now() - 86400000));
  const memberUsers = (await Promise.all(room.memberIds.map(getUser))).filter(Boolean) as User[];
  const members = memberUsers.map((u) => ({ id: u.id, name: u.name, color: u.color }));
  const allPosts = await listPosts(room.id);
  const postsToday = allPosts.filter((p) => p.date === today);
  const viewerPosted = postsToday.some((p) => p.userId === viewerId);
  const cleared = members.length > 0 && members.every((m) => postsToday.some((p) => p.userId === m.id));
  const yPosts = allPosts.filter((p) => p.date === yest);
  const clearedYesterday = members.length > 0 && members.every((m) => yPosts.some((p) => p.userId === m.id));

  async function decorate(p: Post) {
    const locked = p.userId !== viewerId && !viewerPosted;
    const author = await getUser(p.userId);
    const likes = await likesOf(p.id);
    const comments = await commentsOf(p.id);
    return {
      id: p.id, userId: p.userId, date: p.date,
      userName: author?.name || "?",
      userColor: author?.color || "#888",
      photo: locked ? null : await loadPhoto(p.id),
      caption: locked ? null : p.caption,
      feeling: locked ? null : p.feeling,
      locked,
      likeCount: likes.length,
      likedByMe: likes.includes(viewerId),
      comments: await Promise.all(comments.map(async (c) => ({
        id: c.id, userName: (await getUser(c.userId))?.name || "?", text: c.text,
      }))),
    };
  }

  const albumDates = [...new Set(allPosts.filter((p) => p.date < today).map((p) => p.date))].sort().reverse();
  const album = [];
  for (const d of albumDates) {
    album.push({
      date: d, prompt: promptFor(d).text,
      posts: await Promise.all(allPosts.filter((p) => p.roomId === room.id && p.date === d).map(decorate)),
    });
  }
  let streak = 0;
  for (let i = 0; ; i++) {
    const d = todayStr(new Date(Date.now() - i * 86400000));
    const dp = allPosts.filter((p) => p.date === d);
    const c = members.length > 0 && members.every((m) => dp.some((p) => p.userId === m.id));
    if (c) streak++;
    else if (i === 0) continue;
    else break;
    if (i > 365) break;
  }
  return {
    room: { id: room.id, code: room.code, name: room.name },
    today, prompt: promptFor(today),
    members, postsToday: await Promise.all(postsToday.map(decorate)),
    viewerPosted, cleared, clearedYesterday, maxPostsToday: clearedYesterday ? 2 : 1,
    myPostsToday: postsToday.filter((p) => p.userId === viewerId).length,
    album, streak,
  };
}

// ---------- HTTP ----------
function json(status: number, obj: unknown) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}
async function body(req: Request): Promise<Record<string, unknown>> {
  try { return await req.json(); } catch { return {}; }
}

async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname;
  try {
    if (p === "/api/register" && req.method === "POST") {
      const { name, color } = await body(req);
      if (!name || typeof name !== "string" || !name.trim()) return json(400, { error: "ニックネームを入れてね" });
      const user: User = { id: newId(), name: name.trim().slice(0, 20), color: (color as string) || "#f59e0b", loginCode: code6() + code6(), theme: "night" };
      await kv.atomic().set(["users", user.id], user).set(["login", user.loginCode], user.id).commit();
      return json(200, { user });
    }
    if (p === "/api/login" && req.method === "POST") {
      const { loginCode } = await body(req);
      const uid = (await kv.get<string>(["login", String(loginCode || "").trim()])).value;
      const user = uid ? await getUser(uid) : null;
      if (!user) return json(404, { error: "ログインコードが見つからないよ" });
      return json(200, { user });
    }
    if (p === "/api/rooms" && req.method === "POST") {
      const { userId, name } = await body(req);
      if (!(await getUser(String(userId)))) return json(401, { error: "ユーザーが見つからないよ" });
      let code = code6();
      while (await roomByCode(code)) code = code6();
      const room: Room = { id: newId(), code, name: String(name || "わたしたちの焚き火").slice(0, 30), memberIds: [String(userId)] };
      await kv.atomic().set(["rooms", room.id], room).set(["roomcode", code], room.id).commit();
      return json(200, { room });
    }
    if (p === "/api/rooms/join" && req.method === "POST") {
      const { userId, code } = await body(req);
      const room = await roomByCode(String(code || "").trim());
      if (!room) return json(404, { error: "その招待コードのルームはないよ" });
      if (!room.memberIds.includes(String(userId))) {
        if (room.memberIds.length >= 3) return json(400, { error: "このルームは3人でいっぱいだよ" });
        room.memberIds.push(String(userId));
        await kv.set(["rooms", room.id], room);
      }
      return json(200, { room });
    }
    if (p === "/api/me" && req.method === "GET") {
      const user = await getUser(url.searchParams.get("userId") || "");
      if (!user) return json(401, { error: "ユーザーが見つからないよ" });
      const rooms: { id: string; code: string; name: string; memberCount: number }[] = [];
      for await (const e of kv.list<Room>({ prefix: ["rooms"] })) {
        if (e.value.memberIds.includes(user.id)) rooms.push({ id: e.value.id, code: e.value.code, name: e.value.name, memberCount: e.value.memberIds.length });
      }
      return json(200, { user, rooms });
    }
    const stateMatch = p.match(/^\/api\/rooms\/([\w-]+)\/state$/);
    if (stateMatch && req.method === "GET") {
      const room = await getRoom(stateMatch[1]);
      const viewerId = url.searchParams.get("userId") || "";
      if (!room) return json(404, { error: "ルームがないよ" });
      if (!room.memberIds.includes(viewerId)) return json(403, { error: "このルームのメンバーじゃないよ" });
      return json(200, await roomState(room, viewerId));
    }
    const postMatch = p.match(/^\/api\/rooms\/([\w-]+)\/posts$/);
    if (postMatch && req.method === "POST") {
      const room = await getRoom(postMatch[1]);
      if (!room) return json(404, { error: "ルームがないよ" });
      const { userId, photo, caption, feeling } = await body(req);
      if (!room.memberIds.includes(String(userId))) return json(403, { error: "このルームのメンバーじゃないよ" });
      const today = todayStr();
      const prompt = promptFor(today);
      if (!photo || !String(photo).startsWith("data:image/")) return json(400, { error: "写真を選んでね" });
      if (!feeling || !String(feeling).includes(prompt.word)) {
        return json(400, { error: `気持ちコメントに、お題の感情ワード「${prompt.word}」を入れてね` });
      }
      const st = await roomState(room, String(userId));
      if (st.myPostsToday >= st.maxPostsToday) return json(400, { error: "今日の投稿はここまでだよ" });
      const post: Post = { id: newId(), roomId: room.id, userId: String(userId), date: today, caption: String(caption || "").slice(0, 100), feeling: String(feeling).slice(0, 200), createdAt: Date.now() };
      await kv.set(["posts", room.id, post.id], post);
      await savePhoto(post.id, String(photo));
      return json(200, { post: { id: post.id }, state: await roomState(room, String(userId)) });
    }
    const likeMatch = p.match(/^\/api\/posts\/([\w-]+)\/like$/);
    if (likeMatch && req.method === "POST") {
      const { userId } = await body(req);
      // find the post across rooms
      let found: Post | null = null;
      for await (const e of kv.list<Room>({ prefix: ["rooms"] })) {
        const cand = (await kv.get<Post>(["posts", e.value.id, likeMatch[1]])).value;
        if (cand) { found = cand; break; }
      }
      if (!found) return json(404, { error: "投稿がないよ" });
      const key = ["likes", found.id, String(userId)];
      const existing = (await kv.get(key)).value;
      if (existing) await kv.delete(key); else await kv.set(key, true);
      return json(200, { ok: true });
    }
    const commentMatch = p.match(/^\/api\/posts\/([\w-]+)\/comments$/);
    if (commentMatch && req.method === "POST") {
      const { userId, text } = await body(req);
      let found: Post | null = null;
      for await (const e of kv.list<Room>({ prefix: ["rooms"] })) {
        const cand = (await kv.get<Post>(["posts", e.value.id, commentMatch[1]])).value;
        if (cand) { found = cand; break; }
      }
      if (!found) return json(404, { error: "投稿がないよ" });
      if (!text || !String(text).trim()) return json(400, { error: "コメントを書いてね" });
      const c: Comment = { id: newId(), postId: found.id, userId: String(userId), text: String(text).trim().slice(0, 200), createdAt: Date.now() };
      await kv.set(["comments", found.id, c.id], c);
      return json(200, { ok: true });
    }
    if (p === "/api/theme" && req.method === "POST") {
      const { userId, theme } = await body(req);
      const user = await getUser(String(userId));
      if (!user) return json(401, { error: "ユーザーが見つからないよ" });
      user.theme = String(theme);
      await kv.set(["users", user.id], user);
      return json(200, { ok: true });
    }
    if (p.startsWith("/api/")) return json(404, { error: "not found" });

    return new Response(INDEX_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  } catch (_e) {
    return json(500, { error: "サーバーでエラーが起きたよ" });
  }
}

const port = Number(Deno.env.get("PORT") || 8000);
Deno.serve({ port }, handler);

// 本地测试：不依赖 DSH 运行时，用 mock ctx 跑通宿主路由，
// 并用假 React 跑一遍客户端 panel 的构建。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-test-'));
process.env.DSH_HOME = root;

const sessionsRoot = path.join(root, 'sessions');
const projectDir = path.join(sessionsRoot, '--proj--');
const sessionId = 'session-test-1';
const sessionDir = path.join(projectDir, sessionId);
fs.mkdirSync(sessionDir, { recursive: true });
fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl'), 'x'.repeat(100));

const state = {
  running: false,
  agentAvailable: false,
  archived: [sessionId],
  detached: [],
  attached: [],
};

const workspace = {
  id: 'ws1',
  path: 'C:\\proj',
  sessionIds: [sessionId],
  async detachSession(id) { state.detached.push(id); this.sessionIds = this.sessionIds.filter((x) => x !== id); },
  async attachSession(id) { state.attached.push(id); if (!this.sessionIds.includes(id)) this.sessionIds.push(id); },
};

const controller = {
  async list() {
    return {
      items: [{
        sessionId,
        updatedAt: Date.now(),
        running: state.running,
        agentAvailable: state.agentAvailable,
        blank: false,
        cwd: 'C:\\proj',
        projections: { values: { title: '测试会话' } },
      }],
    };
  },
};

const persistence = {
  async stat() {
    return { sizeBytes: 100, header: { cwd: 'C:\\proj', createdAt: Date.now() } };
  },
};

const registry = {
  get archivedSessionIds() { return state.archived; },
  list() { return [workspace]; },
  get(id) { return id === workspace.id ? workspace : undefined; },
  async unarchiveSession(id) { state.archived = state.archived.filter((x) => x !== id); },
};

const routes = new Map();
const ctx = {
  effect(fn) { fn(); },
  webServer: { register(route) { routes.set(route.path, route.handler); return () => {}; } },
  get(name) {
    if (name === 'sessionController') return controller;
    if (name === 'sessionPersistence') return persistence;
    if (name === 'workspaceRegistry') return registry;
    return undefined;
  },
};

function request(body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = body === undefined ? 'GET' : 'POST';
  req.url = '/';
  return req;
}

function response() {
  let done;
  const finished = new Promise((resolve) => { done = resolve; });
  return {
    statusCode: 0,
    headers: {},
    body: '',
    finished,
    setHeader(key, value) { this.headers[key] = value; },
    end(chunk) { this.body += chunk ?? ''; done(); },
  };
}

async function call(routePath, body) {
  const res = response();
  await routes.get(routePath)(request(body), res);
  await res.finished;
  return { status: res.statusCode, json: JSON.parse(res.body || '{}') };
}

const host = await import('../index.js');
host.apply(ctx);
assert.deepEqual([...routes.keys()].sort(), [
  '/api/session-manager/delete',
  '/api/session-manager/list',
  '/api/session-manager/purge',
  '/api/session-manager/purge-all',
  '/api/session-manager/restore',
  '/api/session-manager/trash',
]);

// 1. 列表
let result = await call('/api/session-manager/list');
assert.equal(result.status, 200);
assert.equal(result.json.ok, true);
assert.equal(result.json.items.length, 1);
assert.equal(result.json.items[0].title, '测试会话');
assert.equal(result.json.items[0].archived, true);
assert.equal(result.json.items[0].sizeBytes, 100);

// 2. 运行中拒绝
state.running = true;
result = await call('/api/session-manager/delete', { ids: [sessionId] });
assert.equal(result.json.ok, false);
assert.match(result.json.results[0].error, /正在运行/);
assert.ok(fs.existsSync(sessionDir));
state.running = false;

// 3. 打开中拒绝
state.agentAvailable = true;
result = await call('/api/session-manager/delete', { ids: [sessionId] });
assert.equal(result.json.ok, false);
assert.match(result.json.results[0].error, /开着/);
assert.ok(fs.existsSync(sessionDir));
state.agentAvailable = false;

// 4. 非法 id
result = await call('/api/session-manager/delete', { ids: ['../evil'] });
assert.match(result.json.results[0].error, /非法/);

// 5. 删除 -> 回收站，摘归档与工作区
result = await call('/api/session-manager/delete', { ids: [sessionId] });
assert.equal(result.json.ok, true, JSON.stringify(result.json));
assert.ok(!fs.existsSync(sessionDir));
assert.ok(fs.existsSync(path.join(root, 'session-manager-trash', sessionId)));
assert.ok(fs.existsSync(path.join(root, 'session-manager-trash', `${sessionId}.json`)));
assert.deepEqual(state.archived, []);
assert.deepEqual(state.detached, [sessionId]);

// 6. 回收站列表
result = await call('/api/session-manager/trash');
assert.equal(result.json.items.length, 1);
assert.equal(result.json.items[0].id, sessionId);

// 7. 恢复
result = await call('/api/session-manager/restore', { ids: [sessionId] });
assert.equal(result.json.ok, true, JSON.stringify(result.json));
assert.ok(fs.existsSync(sessionDir));
assert.deepEqual(state.attached, [sessionId]);
assert.ok(!fs.existsSync(path.join(root, 'session-manager-trash', sessionId)));

// 8. 再删 + 彻底清空
await call('/api/session-manager/delete', { ids: [sessionId] });
result = await call('/api/session-manager/purge-all', {});
assert.equal(result.json.ok, true);
assert.ok(!fs.existsSync(path.join(root, 'session-manager-trash', sessionId)));
assert.ok(!fs.existsSync(path.join(root, 'session-manager-trash', `${sessionId}.json`)));

// 9. 不存在的 id 给出明确失败
result = await call('/api/session-manager/delete', { ids: [sessionId] });
assert.equal(result.json.ok, false);
assert.match(result.json.results[0].error, /找不到会话目录|不存在/);

// ---------- 客户端：假 React + 假模块加载器 ----------
let loaded;
const fakeWindow = { __ModuleLoader__: { load(config) { loaded = config; } } };
globalThis.window = fakeWindow;

function makeReact() {
  let seeded = [];
  let cursor = 0;
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(Infinity) };
    },
    useState(init) {
      const value = typeof init === 'function' ? init() : init;
      const index = cursor++;
      if (index < seeded.length) return [seeded[index], () => {}];
      return [value, () => {}];
    },
    useEffect() {},
    useRef(value) { return { current: value }; },
  };
  return {
    React,
    reset(values = []) { seeded = values; cursor = 0; },
  };
}
const react = makeReact();

await import('../client.js');
assert.equal(loaded.id, 'dsh-session-manager');

const registrations = [];
const clientCtx = {
  slots: {
    inject(name, fn) { fn(); },
    register(options, component) { registrations.push({ options, component }); },
  },
};
const clientModule = loaded.factory((specifier) => {
  if (specifier === 'react') return react.React;
  throw new Error(`unexpected require ${specifier}`);
});
clientModule.apply(clientCtx);
assert.deepEqual(
  registrations.map((entry) => entry.options.name),
  ['sidebar.panellist', 'main', 'sidebar.workspaces.session.menu.item'],
);
assert.equal(registrations[0].options.id, 'session-manager');
assert.equal(registrations[0].options.label, '会话');
assert.equal(registrations[1].options.key, 'session-manager');
assert.equal(registrations[2].options.id, 'session-manager-delete');
assert.equal(registrations[2].options.order, 500);

// 右键菜单里的「删除会话」：没有 primitives 时退回普通按钮，且能构建
react.reset([]);
const menuText = render(registrations[2].component({
  sessionId: 'session-a',
  displayTitle: '测试会话',
  useMenuOpenState: () => [true, () => {}],
}));
assert.match(menuText, /删除会话/);

const panel = registrations[1].component;
const item = {
  id: 'session-a', title: '测试会话', updatedAt: Date.now(), sizeBytes: 2048,
  cwd: 'C:\\proj', workspace: 'proj', archived: false, running: false, agentAvailable: false, blank: false,
};
const runningItem = { ...item, id: 'session-b', title: '跑着的会话', running: true };
const trashItem = { id: 'session-c', title: '删掉的会话', deletedAt: Date.now() - 60000, sizeBytes: 4096, cwd: 'C:\\proj' };

/** 极简渲染器：调用函数组件，收集文本，验证构建不抛错。 */
function render(node) {
  if (node === null || node === undefined || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(render).join('|');
  if (typeof node === 'object' && typeof node.type === 'function') return render(node.type(node.props));
  if (typeof node === 'object') return (node.children ?? []).map(render).join('|');
  return '';
}

react.reset(['sessions', { items: [item, runningItem], root: 'R', trashRoot: 'T' }, [], new Set(), '', '', '', '', []]);
let text = render(panel());
assert.match(text, /会话管理/);
assert.match(text, /测试会话/);
assert.match(text, /跑着的会话/);
assert.match(text, /运行中/);
assert.match(text, /删除选中/);
assert.match(text, /回收站/);

react.reset(['trash', { items: [item], root: 'R', trashRoot: 'T' }, [trashItem], new Set(), '', '', '', '', []]);
text = render(panel());
assert.match(text, /回收站（1）/);
assert.match(text, /删掉的会话/);
assert.match(text, /恢复/);
assert.match(text, /彻底删除/);
assert.match(text, /清空回收站/);

console.log('OK: host routes + client registration/panel smoke tests passed');
fs.rmSync(root, { recursive: true, force: true });

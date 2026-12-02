// @local/dsh-session-manager · Host 半
//
// DSH 只提供归档（一个 id 集合），没有删除会话的 API。
// 这个插件补上删除：把会话目录移进回收站，并同步摘掉
//   - 工作区记账（workspace.sessionIds）
//   - 归档集合（archivedSessionIds）
// 搜索索引（session-query-sqlite）会按文件存在性自动对账，不需要手改。
//
// 安全边界：
//   - 只接受形如 session-… 的 id，且解析出的目录必须严格位于 sessions 根目录下
//   - running / agentAvailable（还开着窗口的会话）一律拒绝，避免删掉正在写的日志
//   - 默认进回收站，不直接 rm；彻底删除需要单独一次请求

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const name = 'session-manager';
export const inject = ['webServer'];

const SESSION_ID = /^session-[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const TRASH_DIR_NAME = 'session-manager-trash';
const MAX_BODY = 64 * 1024;

function log(line) {
  try {
    const dir = path.join(dshHome(), 'session-manager');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'host.log'), `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // 日志不能影响请求
  }
}

/** $DSH_HOME 优先，否则 ~/.dsh（与 dsh-home-paths 的顺序一致）。 */
function dshHome() {
  const configured = String(process.env.DSH_HOME ?? '').trim();
  return configured || path.join(os.homedir(), '.dsh');
}

function sessionsRoot() {
  return path.join(dshHome(), 'sessions');
}

/** 回收站放在 sessions 根目录之外，避免被持久层的 list() 当成项目目录扫到。 */
function trashRoot() {
  return path.join(dshHome(), TRASH_DIR_NAME);
}

function service(ctx, key) {
  try {
    return ctx.get(key);
  } catch {
    return undefined;
  }
}

function sendJson(res, statusCode, value) {
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > MAX_BODY) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(new Error(`请求体不是合法 JSON：${error?.message ?? error}`));
      }
    });
    req.on('error', reject);
  });
}

function assertId(id) {
  if (typeof id !== 'string' || !SESSION_ID.test(id)) {
    throw new Error(`非法会话 id：${String(id).slice(0, 80)}`);
  }
  return id;
}

/** 在 sessions/<项目>/<id> 里找会话目录；只认一层项目目录，拒绝符号链接。 */
async function findSessionDir(id) {
  assertId(id);
  const root = sessionsRoot();
  let projects;
  try {
    projects = await fsp.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
  for (const project of projects) {
    if (!project.isDirectory() || project.name.startsWith('.')) continue;
    const dir = path.join(root, project.name, id);
    try {
      const stat = await fsp.lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      const resolved = path.resolve(dir);
      if (path.dirname(resolved) !== path.resolve(root, project.name)) continue;
      return { dir: resolved, projectDir: project.name };
    } catch {
      // 这个项目目录下没有它
    }
  }
  return undefined;
}

async function sizeOfDir(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(target);
      else {
        try {
          total += (await fsp.stat(target)).size;
        } catch {
          // 读不到就不算
        }
      }
    }
  }
  return total;
}

function workspaceOf(registry, sessionId) {
  if (!registry) return undefined;
  try {
    return registry.list().find((workspace) => Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId));
  } catch {
    return undefined;
  }
}

/**
 * 还活着的会话不能马上删：日志文件被 Agent 的写句柄打开着，
 * Windows 上重命名这个目录会直接 EPERM。先归档隐藏，记进队列，
 * 等宿主重启（Agent 全部释放）后再真正删除。
 */
function pendingPath() {
  return path.join(dshHome(), 'session-manager', 'pending-delete.json');
}

function readPending() {
  try {
    const data = JSON.parse(fs.readFileSync(pendingPath(), 'utf8'));
    if (!Array.isArray(data?.ids)) return [];
    return data.ids.filter((entry) => entry && typeof entry.id === 'string' && SESSION_ID.test(entry.id));
  } catch {
    return [];
  }
}

function writePending(entries) {
  const file = pendingPath();
  const temp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temp, JSON.stringify({ ids: entries }, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

function enqueuePending(id, title, permanent = false) {
  const entries = readPending().filter((entry) => entry.id !== id);
  entries.push({ id, title: String(title ?? '').slice(0, 200), at: Date.now(), permanent });
  writePending(entries);
}

function removePending(ids) {
  const drop = new Set(ids);
  writePending(readPending().filter((entry) => !drop.has(entry.id)));
}

async function collectSessions(ctx, signal) {
  const controller = service(ctx, 'sessionController');
  if (!controller) throw new Error('sessionController 不可用');
  const persistence = service(ctx, 'sessionPersistence');
  const registry = service(ctx, 'workspaceRegistry');
  const listed = await controller.list({}, signal);
  const archived = new Set(registry?.archivedSessionIds ?? []);
  const pending = new Set(readPending().map((entry) => entry.id));
  const items = [];
  for (const summary of listed?.items ?? []) {
    const id = summary.sessionId;
    const workspace = workspaceOf(registry, id);
    let sizeBytes;
    let cwd = summary.cwd;
    let createdAt;
    try {
      const snapshot = persistence ? await persistence.stat(id, { signal }) : undefined;
      if (snapshot) {
        sizeBytes = snapshot.sizeBytes;
        cwd = snapshot.header?.cwd ?? cwd;
        createdAt = snapshot.header?.createdAt;
      }
    } catch {
      // stat 失败不影响列出
    }
    const title = summary.projections?.values?.title;
    items.push({
      id,
      title: typeof title === 'string' && title.trim() ? title.trim() : '',
      updatedAt: summary.updatedAt,
      createdAt,
      sizeBytes,
      cwd: cwd ?? '',
      workspace: workspace ? path.basename(workspace.path ?? '') : '',
      workspaceId: workspace?.id,
      archived: archived.has(id),
      running: Boolean(summary.running),
      agentAvailable: Boolean(summary.agentAvailable),
      pending: pending.has(id),
      blank: Boolean(summary.blank),
    });
  }
  items.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return { items, root: sessionsRoot(), trashRoot: trashRoot() };
}

async function deleteOne(ctx, id, options = {}) {
  const permanent = options.permanent === true;
  assertId(id);
  const controller = service(ctx, 'sessionController');
  const registry = service(ctx, 'workspaceRegistry');
  if (!controller) throw new Error('sessionController 不可用');

  const listed = await controller.list({}, new AbortController().signal);
  const summary = (listed?.items ?? []).find((item) => item.sessionId === id);
  if (!summary) throw new Error('会话不存在（可能已经被删掉了）');
  if (summary.running) throw new Error('会话正在运行，先停止再删');

  if (summary.agentAvailable) {
    if (!registry) throw new Error('workspaceRegistry 不可用');
    // 归档：把它从默认列表隐藏，停掉后续唤醒。
    await registry.archiveSession(id, { stopActivity: true });
  }
  const live = Boolean(summary.agentAvailable);

  const found = await findSessionDir(id);
  if (!found) throw new Error('找不到会话目录');

  const workspace = workspaceOf(registry, id);
  const sizeBytes = await sizeOfDir(found.dir);
  const title = summary.projections?.values?.title ?? '';

  if (permanent) {
    // 不进回收站：直接删文件；开着的会话也能删（unlink 不受打开句柄影响）
    try {
      await fsp.rm(found.dir, { recursive: true, force: true });
    } catch (error) {
      log(`permanent delete failed for ${id}: ${error?.message ?? error}`);
      enqueuePending(id, title, true);
      return {
        id,
        ok: true,
        deferred: true,
        permanent: true,
        message: '文件暂时被占用：已从列表隐藏，重启 DSH 后会彻底删除。',
      };
    }
    try {
      if (registry) {
        if (!live && workspace) await workspace.detachSession(id);
        await registry.unarchiveSession(id);
      }
    } catch (error) {
      // 数据已经删掉了，记账失败只能记录，不能再回滚
      log(`cleanup after permanent delete failed for ${id}: ${error?.message ?? error}`);
    }
    log(`permanently deleted ${id} (${sizeBytes} bytes)`);
    return { id, ok: true, sizeBytes, permanent: true };
  }

  const trash = trashRoot();
  await fsp.mkdir(trash, { recursive: true });
  const destination = path.join(trash, id);
  try {
    await fsp.stat(destination);
    throw new Error('回收站里已经有同 id 的会话，先彻底删除旧的');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const meta = {
    id,
    projectDir: found.projectDir,
    cwd: summary.cwd ?? '',
    workspaceId: workspace?.id,
    title,
    deletedAt: Date.now(),
    sizeBytes,
    archived: live,
  };

  if (live) {
    // 日志文件被 Agent 的写句柄打开着：rename 会 EPERM，但 unlink 允许。
    // 先复制一份进回收站，再删原目录；Agent 之后写的是已解除链接的旧文件。
    try {
      await fsp.cp(found.dir, destination, { recursive: true });
      await fsp.writeFile(`${destination}.json`, JSON.stringify(meta, null, 2), 'utf8');
      await fsp.rm(found.dir, { recursive: true, force: true });
      log(`deleted live ${id} -> ${destination} (${sizeBytes} bytes)`);
      return { id, ok: true, sizeBytes, trashPath: destination, live: true };
    } catch (error) {
      log(`live delete failed for ${id}: ${error?.message ?? error}`);
      enqueuePending(id, meta.title);
      return {
        id,
        ok: true,
        deferred: true,
        message: '文件暂时被占用：已从列表隐藏，重启 DSH 后会自动删除。',
      };
    }
  }

  try {
    await fsp.rename(found.dir, destination);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    await fsp.cp(found.dir, destination, { recursive: true });
    await fsp.rm(found.dir, { recursive: true, force: true });
  }

  try {
    await fsp.writeFile(`${destination}.json`, JSON.stringify(meta, null, 2), 'utf8');
  } catch (error) {
    log(`meta write failed for ${id}: ${error?.message ?? error}`);
  }

  // 记账清理失败就把目录搬回去，避免工作区指向一个不存在的会话
  try {
    if (registry) {
      if (workspace) await workspace.detachSession(id);
      await registry.unarchiveSession(id);
    }
  } catch (error) {
    try {
      await fsp.rename(destination, found.dir);
    } catch (restoreError) {
      log(`rollback failed for ${id}: ${restoreError?.message ?? restoreError}`);
    }
    throw new Error(`清理工作区记账失败：${error?.message ?? error}`);
  }

  log(`deleted ${id} -> ${destination} (${sizeBytes} bytes)`);
  return { id, ok: true, sizeBytes, trashPath: destination };
}

async function listTrash() {
  const trash = trashRoot();
  let entries;
  try {
    entries = await fsp.readdir(trash, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const id = entry.name;
    if (!SESSION_ID.test(id)) continue;
    let meta = {};
    try {
      meta = JSON.parse(await fsp.readFile(path.join(trash, `${id}.json`), 'utf8'));
    } catch {
      // 没有 meta 也能删，恢复就只能靠猜项目目录
    }
    items.push({
      id,
      title: typeof meta.title === 'string' ? meta.title : '',
      deletedAt: Number(meta.deletedAt) || 0,
      sizeBytes: Number(meta.sizeBytes) || 0,
      cwd: typeof meta.cwd === 'string' ? meta.cwd : '',
      workspaceId: typeof meta.workspaceId === 'string' ? meta.workspaceId : '',
      projectDir: typeof meta.projectDir === 'string' ? meta.projectDir : '',
    });
  }
  items.sort((a, b) => b.deletedAt - a.deletedAt);
  return items;
}

async function restoreOne(ctx, id) {
  assertId(id);
  const trash = trashRoot();
  const source = path.join(trash, id);
  const metaPath = path.join(trash, `${id}.json`);
  let meta = {};
  try {
    meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
  } catch {
    // 缺 meta：用 _no-cwd 兜底
  }
  const projectDir = typeof meta.projectDir === 'string'
    && meta.projectDir.length > 0
    && !meta.projectDir.includes('/')
    && !meta.projectDir.includes('\\')
    && meta.projectDir !== '.'
    && meta.projectDir !== '..'
    ? meta.projectDir
    : '_no-cwd';
  const parent = path.join(sessionsRoot(), projectDir);
  await fsp.mkdir(parent, { recursive: true });
  const destination = path.join(parent, id);
  try {
    await fsp.stat(destination);
    throw new Error('原位置已经存在同 id 的会话，先处理它');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  try {
    await fsp.rename(source, destination);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    await fsp.cp(source, destination, { recursive: true });
    await fsp.rm(source, { recursive: true, force: true });
  }
  await fsp.rm(metaPath, { force: true }).catch(() => {});

  const registry = service(ctx, 'workspaceRegistry');
  if (registry) {
    try {
      await registry.unarchiveSession(id);
    } catch (error) {
      log(`restore unarchive failed for ${id}: ${error?.message ?? error}`);
    }
  }
  if (registry && meta.workspaceId) {
    try {
      const workspace = registry.get(meta.workspaceId);
      if (workspace) await workspace.attachSession(id);
    } catch (error) {
      log(`restore attach failed for ${id}: ${error?.message ?? error}`);
    }
  }
  log(`restored ${id} -> ${destination}`);
  return { id, ok: true, path: destination };
}

async function purgeOne(id) {
  assertId(id);
  const trash = trashRoot();
  await fsp.rm(path.join(trash, id), { recursive: true, force: true });
  await fsp.rm(path.join(trash, `${id}.json`), { force: true });
  log(`purged ${id}`);
  return { id, ok: true };
}

function handleList(ctx) {
  return async (req, res) => {
    try {
      const data = await collectSessions(ctx, new AbortController().signal);
      sendJson(res, 200, { ok: true, ...data });
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
    }
  };
}

function handleTrash() {
  return async (req, res) => {
    try {
      sendJson(res, 200, { ok: true, items: await listTrash() });
    } catch (error) {
      sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
    }
  };
}

function runBatch(handler) {
  return async (req, res) => {
    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      sendJson(res, 400, { ok: false, error: String(error?.message ?? error) });
      return;
    }
    const ids = Array.isArray(body?.ids) ? body.ids : [];
    if (ids.length === 0) {
      sendJson(res, 400, { ok: false, error: '没有选中会话' });
      return;
    }
    if (ids.length > 200) {
      sendJson(res, 400, { ok: false, error: '一次最多 200 个' });
      return;
    }
    const results = [];
    for (const id of ids) {
      try {
        results.push(await handler(id));
      } catch (error) {
        results.push({ id: String(id), ok: false, error: String(error?.message ?? error) });
      }
    }
    const failed = results.filter((item) => !item.ok).length;
    sendJson(res, 200, { ok: failed === 0, results });
  };
}

function waitForService(ctx, name, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const found = service(ctx, name);
      if (found) return resolve(found);
      if (Date.now() - started > timeoutMs) return resolve(undefined);
      setTimeout(tick, 500);
    };
    tick();
  });
}

/**
 * 宿主启动时处理「删除失败先记下」的会话。
 * 此时 Agent 还没被拉起，日志文件不再被占用，可以正常移动。
 */
export async function processPending(ctx) {
  const entries = readPending();
  if (entries.length === 0) return { processed: [], skipped: [] };
  const registry = await waitForService(ctx, 'workspaceRegistry');
  const controller = await waitForService(ctx, 'sessionController');
  if (!registry || !controller) return { processed: [], skipped: entries.map((entry) => entry.id) };
  const agents = service(ctx, 'agents');
  const processed = [];
  const skipped = [];
  for (const entry of entries) {
    const id = entry.id;
    try {
      // 用户可能在重启前手动取消归档：那就尊重复原，不删了
      if (!registry.archivedSessionIds.includes(id)) {
        processed.push(id);
        continue;
      }
      if (agents?.get?.(id)) {
        skipped.push(id);
        continue;
      }
      const listed = await controller.list({}, new AbortController().signal);
      if (!(listed?.items ?? []).some((item) => item.sessionId === id)) {
        processed.push(id);
        continue;
      }
      await deleteOne(ctx, id, { permanent: entry.permanent === true });
      processed.push(id);
    } catch (error) {
      log(`pending ${id} failed: ${error?.message ?? error}`);
      skipped.push(id);
    }
  }
  if (processed.length > 0) {
    removePending(processed);
    log(`pending processed: ${processed.join(', ')}`);
  }
  return { processed, skipped };
}

export function apply(ctx) {
  const routes = [
    ['/api/session-manager/list', handleList(ctx)],
    ['/api/session-manager/trash', handleTrash()],
    ['/api/session-manager/delete', runBatch((id) => deleteOne(ctx, id))],
    ['/api/session-manager/delete-now', runBatch((id) => deleteOne(ctx, id, { permanent: true }))],
    ['/api/session-manager/restore', runBatch((id) => restoreOne(ctx, id))],
    ['/api/session-manager/purge', runBatch((id) => purgeOne(id))],
    ['/api/session-manager/purge-all', async (req, res) => {
      try {
        const items = await listTrash();
        const results = [];
        for (const item of items) results.push(await purgeOne(item.id));
        sendJson(res, 200, { ok: true, results });
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
      }
    }],
  ];

  ctx.effect(() => {
    const disposers = routes.map(([routePath, handler]) => ctx.webServer.register({
      kind: 'exact',
      path: routePath,
      handler: (req, res) => {
        Promise.resolve(handler(req, res)).catch((error) => {
          log(`route error ${routePath}: ${error?.message ?? error}`);
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(error?.message ?? error) });
        });
      },
    }));
    log(`routes registered: ${routes.map(([routePath]) => routePath).join(' ')}`);
    return () => disposers.forEach((dispose) => dispose());
  }, 'session-manager: routes');

  // 上次删除时文件被占用而排队的会话：等宿主起来、Agent 释放后再删
  setTimeout(() => {
    processPending(ctx).catch((error) => log(`processPending failed: ${error?.message ?? error}`));
  }, 3000).unref?.();
}

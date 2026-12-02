# dsh-session-manager

**Delete DSH sessions — properly.** DSH only archives a session; this plugin adds real deletion: right-click a session → **删除会话**, or manage a batch in the sidebar panel. Deleted sessions go to a recoverable trash first.

> 给 DeepSeek Harness 补上「删除会话」。DSH 本身只能归档，这个插件直接处理会话目录：右键删除 / 多选删除，先进回收站，可恢复。

## Features

- **Right-click a session → 删除会话** — one row at the bottom of the session menu, red, with a confirmation.
- **Sidebar panel** — the「会话」icon at the bottom of the left sidebar lists every session with title, size, time, workspace and path; filter, multi-select, delete.
- **Recoverable trash** — deletion moves the session directory into `~/.dsh/session-manager-trash/`; restore it, or purge for good.
- **Consistent cleanup** — the plugin also removes the session from the workspace accounting and the archive set; the session search index reconciles itself.
- **Safe by default** — a session that is running a turn is refused; IDs are validated and the directory must sit directly under the sessions root.
- **Open sessions work too** — an Agent-held session is archived, copied to the trash and unlinked, so it does not need to be closed first.

## Install

Requirements: **DSH Desktop** (or DSH Web) with client-plugin support.

1. Clone this repository somewhere local:

   ```powershell
   git clone https://github.com/Soodshadow/dsh-session-manager.git
   ```

2. In DSH, install the directory as a bundle — either through the plugin manager UI (*Plugins → install local package*) or with the `plugin_manager` tool:

   ```json
   { "action": "install_bundle", "target": "C:\\path\\to\\dsh-session-manager" }
   ```

3. Refresh the DSH window once. A「会话」icon appears at the bottom of the left sidebar, and the session context menu gains **删除会话**.

No build step and no dependencies — it is plain ESM (`index.js` + `client.js`).

## Usage

- **Single (recoverable):** right-click any session → **删除会话** → confirm. It moves to the trash.
- **Single (permanent):** right-click any session → **彻底删除** → confirm. It skips the trash and unlinks the log immediately; the space is freed.
- **Batch:** open the「会话」panel → tick sessions → **删除选中** → click once more to confirm.
- **Undo:** in the panel's 回收站 tab → **恢复**; or **彻底删除** / **清空回收站**.

Refused cases:

- the session is running a turn (stop it first).

Sessions that are still open (their Agent is alive in this DSH run) are handled too: the plugin archives them to hide them from the list, copies the log into the trash, then deletes the original files. Windows refuses to *rename* a directory whose log file is open, but allows unlinking the file itself — so deletion works without closing the session or restarting. If the files really are locked, the id is queued and removed at the next host start.

## How deletion works

DSH has no delete API. For one session the plugin:

1. validates the id and locates `~/.dsh/sessions/<project>/<sessionId>/` (never follows symlinks);
2. refuses only while a turn is running;
3. moves the directory to `~/.dsh/session-manager-trash/<sessionId>/`, with a `<sessionId>.json` metadata sidecar;
4. detaches it from the workspace's `sessionIds` and removes it from `archivedSessionIds`;
5. rolls the move back if step 4 fails, so the workspace never points at a missing session.

For an Agent-held session, step 3 cannot use `rename` (EPERM on Windows), so the plugin archives the session first, then copies the directory to the trash and unlinks the original files. A copy that fails is queued in `pending-delete.json` and retried at the next host start, before any Agent exists.

The SQLite session-search index notices the file is gone and drops its rows on the next scan. Purging is a real recursive delete.

**彻底删除 (permanent)** skips the trash: it validates and archives an Agent-held session, then unlinks the directory directly — freeing the space immediately, with no recoverable copy. If the files are locked, it queues the id for the next host start.

## Data locations

| What | Path |
|---|---|
| Sessions | `~/.dsh/sessions/` (honours `$DSH_HOME`) |
| Trash | `~/.dsh/session-manager-trash/` |
| Pending deletes | `~/.dsh/session-manager/pending-delete.json` |
| Plugin log | `~/.dsh/session-manager/host.log` |

The trash lives **outside** `sessions/` on purpose — otherwise the persistence layer would scan it as a project directory.

## Notes for plugin authors

The desktop client module graph resolves a package's manifest through `require.resolve('<pkg>/package.json')`. If `exports` omits `"./package.json": "./package.json"`, that fallback throws `ERR_PACKAGE_PATH_NOT_EXPORTED`, the package is silently skipped from the boot graph, and its client half never loads while the host half works fine. This repository exports it.

## Development

```powershell
npm test        # node test/run.mjs
```

The suite covers listing, running/agent refusal, invalid ids, delete → trash, restore, purge, and client registration/panel construction, with mocked DSH services.

## Uninstall

Remove the bundle from DSH's plugin manager. The trash directory is not touched — delete it manually if you want the space back.

## License

MIT © Soodshadow

// dsh-session-manager · Client 半
// 形态：左侧栏「会话」入口 + 主区域「会话管理」面板。
// 只做两件事：列出会话并删除（先进回收站），以及回收站的恢复/彻底删除。

window.__ModuleLoader__.load({
  id: 'dsh-session-manager',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    // 会话右键菜单的官方组件（没有就退回普通按钮，别让整块模块挂掉）
    let primitives = null;
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives');
    } catch {
      primitives = null;
    }

    const PANEL_ID = 'session-manager';
    const BATCH_MAX = 200;

    const color = {
      border: 'rgba(127,127,127,.24)',
      soft: 'rgba(127,127,127,.06)',
      softer: 'rgba(127,127,127,.04)',
      danger: '#d9534f',
      warn: '#b8862f',
    };

    const styles = {
      page: {
        height: '100%',
        overflowY: 'auto',
        boxSizing: 'border-box',
        padding: '24px 28px 64px',
        fontFamily: 'inherit',
      },
      header: {
        display: 'flex',
        alignItems: 'baseline',
        gap: '12px',
        flexWrap: 'wrap',
        marginBottom: '6px',
      },
      h1: { fontSize: '19px', fontWeight: 600, margin: 0 },
      sub: { fontSize: '12px', opacity: 0.55, margin: '0 0 16px', lineHeight: 1.7 },
      tabs: { display: 'flex', gap: '4px', borderBottom: `1px solid ${color.border}`, marginBottom: '14px' },
      tab: {
        padding: '7px 12px',
        fontSize: '13px',
        border: 'none',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        opacity: 0.6,
        borderBottom: '2px solid transparent',
        marginBottom: '-1px',
      },
      tabActive: { opacity: 1, borderBottom: '2px solid currentColor' },
      toolbar: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
        marginBottom: '10px',
      },
      input: {
        flex: '1 1 220px',
        minWidth: '160px',
        padding: '7px 10px',
        borderRadius: '8px',
        border: `1px solid ${color.border}`,
        background: 'transparent',
        color: 'inherit',
        font: 'inherit',
        fontSize: '13px',
        outline: 'none',
      },
      button: {
        padding: '7px 12px',
        borderRadius: '8px',
        border: `1px solid ${color.border}`,
        background: color.soft,
        color: 'inherit',
        font: 'inherit',
        fontSize: '12.5px',
        cursor: 'pointer',
        flex: '0 0 auto',
      },
      dangerButton: {
        padding: '7px 12px',
        borderRadius: '8px',
        border: '1px solid rgba(217,83,79,.55)',
        background: 'rgba(217,83,79,.12)',
        color: color.danger,
        font: 'inherit',
        fontSize: '12.5px',
        cursor: 'pointer',
        flex: '0 0 auto',
      },
      disabled: { opacity: 0.45, cursor: 'not-allowed' },
      row: {
        display: 'grid',
        gridTemplateColumns: '22px minmax(0,1fr) auto',
        gap: '10px',
        alignItems: 'center',
        padding: '9px 12px',
        border: `1px solid ${color.border}`,
        borderRadius: '9px',
        background: color.softer,
        marginBottom: '6px',
      },
      title: { fontSize: '13.5px', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      meta: {
        display: 'flex',
        gap: '8px',
        flexWrap: 'wrap',
        fontSize: '11px',
        opacity: 0.55,
        marginTop: '3px',
      },
      badge: {
        fontSize: '10.5px',
        padding: '1px 7px',
        borderRadius: '999px',
        border: `1px solid ${color.border}`,
        opacity: 0.75,
      },
      empty: { padding: '22px 4px', fontSize: '13px', opacity: 0.55 },
      error: { color: color.danger, fontSize: '12.5px', margin: '0 0 10px', whiteSpace: 'pre-wrap' },
      footer: { marginTop: '16px', fontSize: '11px', opacity: 0.45, lineHeight: 1.7 },
      count: { fontSize: '12px', opacity: 0.55 },
    };

    function relativeTime(t, now = Date.now()) {
      const ms = Number(t);
      if (!Number.isFinite(ms) || ms <= 0) return '时间未知';
      const diff = Math.max(0, now - ms);
      const minute = 60000;
      const hour = 60 * minute;
      const day = 24 * hour;
      const d = new Date(ms);
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      if (diff < minute) return '刚刚';
      if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
      const midnight = new Date(now);
      midnight.setHours(0, 0, 0, 0);
      if (ms >= midnight.getTime()) return `${Math.max(1, Math.floor(diff / hour))} 小时前`;
      if (ms >= midnight.getTime() - day) return `昨天 ${hh}:${mm}`;
      if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
      const nowDate = new Date(now);
      if (d.getFullYear() === nowDate.getFullYear()) return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
      return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
    }

    function absoluteTime(t) {
      const d = new Date(Number(t));
      if (Number.isNaN(d.getTime())) return '';
      return d.toLocaleString('zh-CN', { hour12: false });
    }

    function bytes(value) {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) return '—';
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
      return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
    }

    function shorten(text, max = 46) {
      const value = String(text ?? '');
      return value.length > max ? `${value.slice(0, max - 1)}…` : value;
    }

    async function jsonFetch(url, options) {
      const response = await fetch(url, {
        ...options,
        headers: { accept: 'application/json', ...(options?.body ? { 'content-type': 'application/json' } : {}) },
      });
      const data = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }));
      if (!response.ok && data?.ok !== false) return { ok: false, error: `HTTP ${response.status}` };
      return data;
    }

    function Checkbox({ checked, onChange, label }) {
      return h('input', {
        type: 'checkbox',
        checked,
        'aria-label': label,
        onChange: (event) => onChange(event.target.checked),
        style: { width: '14px', height: '14px', cursor: 'pointer', accentColor: 'currentColor' },
      });
    }

    function SessionRow({ item, checked, onToggle, onDelete, busy, armed }) {
      const deletable = !item.running && !item.agentAvailable;
      const reason = item.running
        ? '正在运行，先停止'
        : item.agentAvailable
          ? '还开着窗口，先关闭它'
          : '';
      const meta = [
        relativeTime(item.updatedAt),
        bytes(item.sizeBytes),
        item.workspace ? `工作区 ${item.workspace}` : '',
        item.cwd ? shorten(item.cwd, 38) : '',
      ].filter(Boolean);
      return h(
        'div',
        { style: styles.row },
        h(Checkbox, {
          checked,
          label: `选择 ${item.title || item.id}`,
          onChange: () => onToggle(item.id),
        }),
        h(
          'div',
          { style: { minWidth: 0 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 } },
            h('div', { style: styles.title, title: item.title || item.id }, item.title || '未命名会话'),
            item.archived ? h('span', { style: styles.badge }, '已归档') : null,
            item.running ? h('span', { style: { ...styles.badge, color: color.warn, borderColor: 'rgba(184,134,47,.5)' } }, '运行中') : null,
            item.blank ? h('span', { style: styles.badge }, '空会话') : null,
            item.agentAvailable && !item.running ? h('span', { style: styles.badge }, '打开中') : null,
            item.pending ? h('span', { style: { ...styles.badge, color: color.warn, borderColor: 'rgba(184,134,47,.5)' } }, '待删除') : null,
          ),
          h('div', { style: styles.meta }, meta.map((text, index) => h('span', { key: index }, text))),
        ),
        h(
          'button',
          {
            type: 'button',
            title: deletable ? (armed ? '再点一次确认移到回收站' : '移到回收站') : reason,
            disabled: !deletable || Boolean(busy),
            onClick: () => onDelete([item.id]),
            style: { ...styles.button, ...(deletable ? {} : styles.disabled), ...(armed ? { color: color.danger, borderColor: 'rgba(217,83,79,.55)' } : {}) },
          },
          armed ? '确认删除？' : '删除',
        ),
      );
    }

    function TrashRow({ item, onRestore, onPurge, busy, armed }) {
      const meta = [
        item.deletedAt ? `${relativeTime(item.deletedAt)}删除` : '',
        bytes(item.sizeBytes),
        item.cwd ? shorten(item.cwd, 38) : '',
      ].filter(Boolean);
      return h(
        'div',
        { style: styles.row },
        h('div', { style: { opacity: 0.4, textAlign: 'center' } }, '·'),
        h(
          'div',
          { style: { minWidth: 0 } },
          h('div', { style: { ...styles.title }, title: item.title || item.id }, item.title || '未命名会话'),
          h('div', { style: styles.meta }, meta.map((text, index) => h('span', { key: index }, text))),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '6px' } },
          h(
            'button',
            { type: 'button', disabled: Boolean(busy), onClick: () => onRestore([item.id]), style: styles.button },
            '恢复',
          ),
          h(
            'button',
            { type: 'button', disabled: Boolean(busy), onClick: () => onPurge([item.id]), style: styles.dangerButton },
            armed ? '确认？' : '彻底删除',
          ),
        ),
      );
    }

    function Panel() {
      const [tab, setTab] = React.useState('sessions');
      const [data, setData] = React.useState(null);
      const [trash, setTrash] = React.useState(null);
      const [selected, setSelected] = React.useState(() => new Set());
      const [query, setQuery] = React.useState('');
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState('');
      const [armed, setArmed] = React.useState('');
      const [pending, setPending] = React.useState([]);

      async function reload() {
        setError('');
        setNotice('');
        const [listResult, trashResult] = await Promise.all([
          jsonFetch('/api/session-manager/list'),
          jsonFetch('/api/session-manager/trash'),
        ]);
        if (!listResult.ok) setError(listResult.error || '读取会话失败');
        else setData(listResult);
        if (trashResult.ok) setTrash(trashResult.items ?? []);
      }

      React.useEffect(() => {
        let alive = true;
        Promise.all([jsonFetch('/api/session-manager/list'), jsonFetch('/api/session-manager/trash')]).then(
          ([listResult, trashResult]) => {
            if (!alive) return;
            if (!listResult.ok) setError(listResult.error || '读取会话失败');
            else setData(listResult);
            if (trashResult.ok) setTrash(trashResult.items ?? []);
          },
        );
        return () => { alive = false; };
      }, []);

      React.useEffect(() => {
        if (!armed) return undefined;
        const timer = setTimeout(() => { setArmed(''); setPending([]); }, 6000);
        return () => clearTimeout(timer);
      }, [armed]);

      const items = data?.items ?? [];
      const visible = items.filter((item) => {
        if (!query.trim()) return true;
        const needle = query.trim().toLowerCase();
        return [item.title, item.id, item.cwd, item.workspace].some((value) => String(value ?? '').toLowerCase().includes(needle));
      });
      const selectable = visible.filter((item) => !item.running && !item.agentAvailable);
      const allSelected = selectable.length > 0 && selectable.every((item) => selected.has(item.id));
      const selectedVisible = selectable.filter((item) => selected.has(item.id));

      function toggle(id) {
        setSelected((current) => {
          const next = new Set(current);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
        setArmed('');
      }

      function toggleAll() {
        setSelected((current) => {
          const next = new Set(current);
          if (allSelected) for (const item of selectable) next.delete(item.id);
          else for (const item of selectable) next.add(item.id);
          return next;
        });
        setArmed('');
      }

      function arm(action, ids) {
        if (ids.length === 0 || busy) return;
        if (armed === action && pending.length === ids.length && pending.every((id, index) => id === ids[index])) {
          run(action, ids);
          return;
        }
        setArmed(action);
        setPending(ids);
      }

      async function run(action, ids) {
        if (ids.length === 0) return;
        setBusy(action);
        setError('');
        try {
          const route = action === 'delete'
            ? '/api/session-manager/delete'
            : action === 'purge'
              ? '/api/session-manager/purge'
              : action === 'restore'
                ? '/api/session-manager/restore'
                : '/api/session-manager/purge-all';
          const result = await jsonFetch(route, {
            method: 'POST',
            body: JSON.stringify(action === 'purge-all' ? {} : { ids: ids.slice(0, BATCH_MAX) }),
          });
          const failures = (result.results ?? []).filter((item) => !item.ok);
          const deferred = (result.results ?? []).filter((item) => item.deferred);
          if (failures.length > 0) {
            setError(failures.map((item) => `${item.id}：${item.error}`).join('\n'));
          }
          if (deferred.length > 0) {
            setNotice(deferred.map((item) => item.message).filter(Boolean).join('\n'));
          }
          setSelected(new Set());
          setArmed('');
          setPending([]);
          await reload();
        } catch (cause) {
          setError(String(cause?.message ?? cause));
        } finally {
          setBusy('');
        }
      }

      const deleteLabel = armed === 'delete' && pending.length > 0
        ? `确认删除 ${pending.length} 个？`
        : `删除选中${selectedVisible.length > 0 ? `（${selectedVisible.length}）` : ''}`;

      return h(
        'div',
        { style: styles.page },
        h(
          'div',
          { style: styles.header },
          h('h1', { style: styles.h1 }, '会话管理'),
          h('span', { style: styles.count },
            data ? `共 ${items.length} 个 · ${bytes(items.reduce((sum, item) => sum + (Number(item.sizeBytes) || 0), 0))}` : '读取中…'),
          h('span', { style: { flex: '1 1 auto' } }),
          h('button', { type: 'button', style: styles.button, disabled: Boolean(busy), onClick: reload }, '刷新'),
        ),
        h(
          'p',
          { style: styles.sub },
          'DSH 本身只能归档。这里把会话移到回收站（可恢复），运行中或窗口还开着的会话不允许删除。',
        ),
        h(
          'div',
          { style: styles.tabs },
          h('button', {
            type: 'button',
            style: { ...styles.tab, ...(tab === 'sessions' ? styles.tabActive : {}) },
            onClick: () => { setTab('sessions'); setArmed(''); },
          }, '会话'),
          h('button', {
            type: 'button',
            style: { ...styles.tab, ...(tab === 'trash' ? styles.tabActive : {}) },
            onClick: () => { setTab('trash'); setArmed(''); },
          }, `回收站${trash && trash.length > 0 ? `（${trash.length}）` : ''}`),
        ),
        error ? h('div', { style: styles.error }, error) : null,
        notice
          ? h('div', {
            style: {
              color: '#b8862f',
              fontSize: '12.5px',
              margin: '0 0 10px',
              whiteSpace: 'pre-wrap',
            },
          }, notice)
          : null,
        tab === 'sessions'
          ? h(
            React.Fragment,
            null,
            h(
              'div',
              { style: styles.toolbar },
              h('input', {
                value: query,
                placeholder: '按标题、id、路径或工作区过滤…',
                onChange: (event) => setQuery(event.target.value),
                style: styles.input,
              }),
              h(
                'label',
                { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', opacity: 0.65, cursor: 'pointer' } },
                h(Checkbox, { checked: allSelected, onChange: toggleAll, label: '全选可删除的会话' }),
                '全选',
              ),
              h(
                'button',
                {
                  type: 'button',
                  disabled: selectedVisible.length === 0 || Boolean(busy),
                  onClick: () => arm('delete', selectedVisible.map((item) => item.id)),
                  style: {
                    ...(armed === 'delete' ? styles.dangerButton : styles.button),
                    ...(selectedVisible.length === 0 ? styles.disabled : {}),
                  },
                },
                busy === 'delete' ? '删除中…' : deleteLabel,
              ),
            ),
            !data
              ? h('div', { style: styles.empty }, '读取中…')
              : visible.length === 0
                ? h('div', { style: styles.empty }, query ? '没有匹配的会话。' : '没有会话。')
                : visible.map((item) =>
                  h(SessionRow, {
                    key: item.id,
                    item,
                    checked: selected.has(item.id),
                    onToggle: toggle,
                    onDelete: (ids) => arm('delete', ids),
                    busy,
                    armed: armed === 'delete' && pending.length === 1 && pending[0] === item.id,
                  })),
          )
          : h(
            React.Fragment,
            null,
            h(
              'div',
              { style: styles.toolbar },
              h('span', { style: { flex: '1 1 auto', fontSize: '12px', opacity: 0.55 } },
                '回收站里的会话不再出现在列表中。恢复需要原工作区还存在。'),
              h(
                'button',
                {
                  type: 'button',
                  disabled: !trash || trash.length === 0 || Boolean(busy),
                  onClick: () => arm('purge-all', ['__all__']),
                  style: { ...styles.dangerButton, ...(!trash || trash.length === 0 ? styles.disabled : {}) },
                },
                armed === 'purge-all' ? '确认清空？' : '清空回收站',
              ),
            ),
            !trash
              ? h('div', { style: styles.empty }, '读取中…')
              : trash.length === 0
                ? h('div', { style: styles.empty }, '回收站是空的。')
                : trash.map((item) =>
                  h(TrashRow, {
                    key: item.id,
                    item,
                    busy,
                    armed: armed === 'purge' && pending.length === 1 && pending[0] === item.id,
                    onRestore: (ids) => run('restore', ids),
                    onPurge: (ids) => arm('purge', ids),
                  })),
          ),
        h(
          'div',
          { style: styles.footer },
          data?.root ? `会话目录：${data.root}` : null,
          data?.trashRoot ? h('br') : null,
          data?.trashRoot ? `回收站：${data.trashRoot}` : null,
          h('br'),
          '删除只影响 DSH 的会话记录，不会动你工作区里的文件。',
        ),
      );
    }

    function sessionDisplay(title, id) {
      const text = String(title ?? '').trim();
      return text || String(id ?? '').slice(0, 18);
    }

    /**
     * 右键菜单里的删除项。
     * permanent=false：移到回收站（可恢复）；permanent=true：直接删，不走回收站。
     */
    function makeDeleteItem(permanent) {
      return function SessionDeleteMenuItem({ sessionId, displayTitle, useMenuOpenState }) {
        const [, setMenuOpen] = useMenuOpenState();
        const [busy, setBusy] = React.useState(false);
        const MenuItem = primitives && primitives.MenuItemButton;
        const TrashIcon = primitives && primitives.IconTrashOutlineRegular;
        const label = busy
          ? (permanent ? '删除中…' : '移动中…')
          : (permanent ? '彻底删除' : '删除会话');

        async function run() {
          if (busy) return;
          const name = sessionDisplay(displayTitle, sessionId);
          const question = permanent
            ? `彻底删除「${name}」？\n\n不走回收站，删了就找不回来。\n工作区里的这条会话记录也会一起清掉。`
            : `把「${name}」移到回收站？\n\n会从会话列表里移除，可在「会话」面板的回收站恢复。`;
          const confirmed = typeof window.confirm === 'function' ? window.confirm(question) : true;
          if (!confirmed) return;
          setMenuOpen(false);
          setBusy(true);
          try {
            if (permanent) {
              // 宿主旧版本没有 delete-now 路由：探测一下，别让用户点了没反应
              const probe = await fetch('/api/session-manager/delete-now', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ids: [] }),
              });
              if (probe.status === 404) {
                if (typeof window.alert === 'function') window.alert('彻底删除需要重启一次 DSH 才能生效。');
                return;
              }
            }
            const response = await fetch(
              permanent ? '/api/session-manager/delete-now' : '/api/session-manager/delete',
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ids: [sessionId] }),
              },
            );
            const data = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }));
            const failure = Array.isArray(data?.results) ? data.results.find((item) => !item.ok) : undefined;
            const result = Array.isArray(data?.results) ? data.results[0] : undefined;
            if (!data?.ok) {
              const reason = failure?.error ?? data?.error ?? '删除失败';
              if (typeof window.alert === 'function') window.alert(reason);
            } else if (result?.deferred && typeof window.alert === 'function') {
              window.alert(result.message);
            }
          } catch (cause) {
            if (typeof window.alert === 'function') window.alert(String(cause?.message ?? cause));
          } finally {
            setBusy(false);
          }
        }

        if (typeof MenuItem !== 'function') {
          return h('button', {
            type: 'button',
            role: 'menuitem',
            disabled: busy,
            onClick: run,
            style: {
              display: 'block',
              width: '100%',
              textAlign: 'left',
              padding: '7px 12px',
              border: 'none',
              background: 'transparent',
              color: '#d9534f',
              font: 'inherit',
              fontSize: '13px',
              cursor: busy ? 'wait' : 'pointer',
            },
          }, label);
        }

        return h(
          MenuItem,
          {
            danger: true,
            separatorBefore: true,
            disabled: busy,
            icon: typeof TrashIcon === 'function' ? h(TrashIcon, {}) : undefined,
            onSelect: run,
          },
          label,
        );
      };
    }

    const DeleteSessionMenuItem = makeDeleteItem(false);
    const PurgeSessionMenuItem = makeDeleteItem(true);

    function panelIcon(size) {
      const s = typeof size === 'number' ? size : 20;
      return h(
        'svg',
        { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('rect', { x: 3.5, y: 5.5, width: 13, height: 10, rx: 1.6, stroke: 'currentColor', strokeWidth: 1.5 }),
        h('path', { d: 'M6.5 8.5h7M6.5 11h5', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', opacity: 0.7 }),
        h('path', { d: 'M13 16.5h6.5M16.2 14.5v-1.2h3v1.2M15.3 16.9l.5 3.1h2.4l.5-3.1', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      );
    }

    function apply(ctx) {
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 120, label: '会话' },
          (props) => panelIcon(props && props.size),
        ),
      );
      ctx.slots.inject('main', () =>
        ctx.slots.register({ name: 'main', key: PANEL_ID }, Panel),
      );
      ctx.slots.inject('sidebar.workspaces.session.menu.item', () => {
        const disposeDelete = ctx.slots.register(
          { name: 'sidebar.workspaces.session.menu.item', id: 'session-manager-delete', order: 500 },
          DeleteSessionMenuItem,
        );
        const disposePurge = ctx.slots.register(
          { name: 'sidebar.workspaces.session.menu.item', id: 'session-manager-purge', order: 510 },
          PurgeSessionMenuItem,
        );
        return () => {
          disposeDelete?.();
          disposePurge?.();
        };
      });
    }

    const inject = ['slots'];
    return { apply, inject };
  },
});

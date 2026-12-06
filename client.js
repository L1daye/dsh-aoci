// dsh-aoci — Client half.
//
// Two surfaces, one idea: the AOCI cognition index as an instrument rack at night — graphite panel,
// one live lamp per channel, one green accent, colour only where it means "live". A compact control
// sits in the composer (switch each project on/off); a full "AOCI" conversation view shows the value
// card, change ledger, constraints, directory map and index-file inventory for the selected project,
// with a 中文 / EN toggle in its top-right.
//
// Design system (kept identical across both surfaces):
//   ramp    graphite; text roles primary #ececec / secondary #9b9b9b / muted #7a7a7a
//   accent  one green #5fbf8f (live), red #c05555 (error) — nothing else is coloured
//   grid    4px; radii controls 8, cards 12, panels 14
//   signature  the square status lamp at the head of every row
//   no glow, no gradient, no emoji.
window.__ModuleLoader__.load({
  id: '@lidaye114/dsh-aoci',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TOKEN_ROUTE = '/aoci/api/token'
    const STATE_ROUTE = '/aoci/api/state'
    const TOGGLE_ROUTE = '/aoci/api/toggle'
    const COGNITION_ROUTE = '/aoci/api/cognition'
    const ASSETS_ROUTE = '/aoci/api/assets'
    const ASSET_FILE_ROUTE = '/aoci/api/assets/file'
    const ASSET_RESTORE_ROUTE = '/aoci/api/assets/restore'
    const LANG_KEY = 'dsh-aoci-lang'

    let tokenPromise = null
    function fetchToken() {
      if (!tokenPromise) {
        tokenPromise = fetch(TOKEN_ROUTE, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`token route HTTP ${r.status}`))))
          .then((body) => {
            if (!body || typeof body.token !== 'string' || body.token.length < 16) throw new Error('no token')
            return body.token
          })
          .catch((error) => { tokenPromise = null; throw error })
      }
      return tokenPromise
    }
    function apiFetch(pathname, options = {}) {
      const request = (token) => fetch(pathname, {
        ...options,
        credentials: 'same-origin',
        headers: { accept: 'application/json', ...(options.headers || {}), authorization: `Bearer ${token}` },
      })
      return fetchToken().then(request).then((response) => {
        if (response.status !== 401) return response
        tokenPromise = null
        return fetchToken().then(request)
      })
    }
    const getJson = (p) => apiFetch(p).then((r) => r.json())
    const postJson = (p, body) => apiFetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json())

    // ---- formatting ---------------------------------------------------------------------------
    const fmtBytes = (n) => {
      if (typeof n !== 'number') return '—'
      if (n < 1024) return `${n} B`
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
      return `${(n / (1024 * 1024)).toFixed(1)} MB`
    }
    const shortSha = (s) => (s ? String(s).slice(0, 8) : '—')

    // ---- i18n ---------------------------------------------------------------------------------
    const I18N = {
      zh: {
        railProjects: '项目', noProjects: 'repos.json 里没有项目',
        loadingState: '正在读取 AOCI 状态…', loadingCognition: '正在加载认知…', errorPrefix: '错误：',
        noIndex: '这个仓库没有 aoci.txt —— 尚未建立索引。用 aoci_init 接入。',
        aligned: '已对齐', notAligned: '未对齐', unknown: '未知',
        entries: '条目', coverage: '覆盖率', sCoverage: 'S 覆盖', budget: '预算',
        blindOf: '{b} 个盲区 / 共 {s} 个源', sourcesUnknown: '源数未知',
        entriesPerSources: '条目 / 源', constraintsN: '{p}/{e} 条约束', stHealthy: '健康',
        changeLedger: '变更账本', commits: '{n} 次提交',
        noCommits: '还没有提交改动 aoci.code.txt', noSubject: '(无标题)',
        constraints: '约束', withS: '{n} 条含 S', noConstraints: '没有记录 S 约束',
        directoryMap: '目录地图', dirsN: '{n} 个目录',
        indexAssets: '索引资产', missing: '缺失',
        managedFiles: '受管索引文件', readOnly: '只读',
        linesEol: '{n} 行 · {eol} · {size}',
        foot: '模式 {m} · 作用域 {s} · 待处理 {p}', modeGoverned: '受治理', modeDegraded: '降级',
        ledgerCount: '{n} 条',
        edit: '编辑', save: '保存', cancel: '取消', restore: '恢复', backupsLabel: '备份', noBackups: '无备份',
        saved: '已保存', conflict: '文件已被改动，请刷新后重试', saveFailed: '保存失败',
        editorTitle: '编辑 {name}', editorMeta: '{n} 行 · {b}',
      },
      en: {
        railProjects: 'Projects', noProjects: 'No projects in repos.json',
        loadingState: 'Loading AOCI state…', loadingCognition: 'Loading cognition…', errorPrefix: 'Error: ',
        noIndex: 'This repository has no aoci.txt — it is not indexed yet. Use aoci_init to onboard it.',
        aligned: 'Aligned', notAligned: 'Not aligned', unknown: 'Unknown',
        entries: 'Entries', coverage: 'Coverage', sCoverage: 'S coverage', budget: 'Budget',
        blindOf: '{b} blind of {s} sources', sourcesUnknown: 'sources unknown',
        entriesPerSources: 'entries / sources', constraintsN: '{p}/{e} constraints', stHealthy: 'healthy',
        changeLedger: 'Change ledger', commits: '{n} commits',
        noCommits: 'No commits touch aoci.code.txt yet', noSubject: '(no subject)',
        constraints: 'Constraints', withS: '{n} with S', noConstraints: 'No S constraints recorded',
        directoryMap: 'Directory map', dirsN: '{n} dirs',
        indexAssets: 'Index assets', missing: 'missing',
        managedFiles: 'Managed index files', readOnly: 'read-only',
        linesEol: '{n} lines · {eol} · {size}',
        foot: 'mode {m} · scope {s} · pending {p}', modeGoverned: 'governed', modeDegraded: 'degraded',
        ledgerCount: '{n} entries',
        edit: 'Edit', save: 'Save', cancel: 'Cancel', restore: 'Restore', backupsLabel: 'Backups', noBackups: 'No backups',
        saved: 'Saved', conflict: 'File changed on disk; reload and retry', saveFailed: 'Save failed',
        editorTitle: 'Edit {name}', editorMeta: '{n} lines · {b}',
      },
    }
    const tr = (lang, key, params) => {
      const table = I18N[lang] || I18N.zh
      let s = table[key] != null ? table[key] : (I18N.en[key] != null ? I18N.en[key] : key)
      if (params) for (const k of Object.keys(params)) s = s.split('{' + k + '}').join(String(params[k]))
      return s
    }

    const Lamp = ({ tone }) => h('span', { className: `dsh-aoci-lamp is-${tone}`, 'aria-hidden': 'true' })

    // ---- composer control ---------------------------------------------------------------------
    function Row({ project, busy, onToggle }) {
      const tone = project.lastError ? 'error' : project.enabled ? 'live' : 'idle'
      const count = project.tools && project.tools.total ? `${project.tools.visible}/${project.tools.total}` : '0'
      return h('div', { className: 'dsh-aoci-row' },
        h(Lamp, { tone }),
        h('span', { className: 'dsh-aoci-name', title: project.root }, project.name),
        h('span', { className: 'dsh-aoci-count' }, project.enabled ? count : '—'),
        h('button', {
          type: 'button',
          className: `dsh-aoci-sw${project.enabled ? ' is-on' : ''}`,
          role: 'switch',
          'aria-checked': project.enabled ? 'true' : 'false',
          'aria-label': `${project.name} ${project.enabled ? 'on' : 'off'}`,
          disabled: busy,
          title: project.lastError || (project.enabled ? 'Switch off: dispose the tools and stop the process' : 'Switch on: start aoci mcp and register its tools'),
          onClick: () => onToggle(project, !project.enabled),
        }, h('span', { className: 'dsh-aoci-knob', 'aria-hidden': 'true' })))
    }

    function Panel({ sessionId }) {
      const [state, setState] = React.useState(null)
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(null)
      const stateUrl = sessionId ? `${STATE_ROUTE}?sessionId=${encodeURIComponent(sessionId)}` : STATE_ROUTE
      const load = React.useCallback(() => { getJson(stateUrl).then(setState).catch(() => setState(null)) }, [stateUrl])
      React.useEffect(() => { load(); const t = setInterval(load, 10_000); return () => clearInterval(t) }, [load])
      const projects = state && Array.isArray(state.projects) ? state.projects : []
      const onCount = projects.filter((p) => p.enabled).length
      const toggle = (project, on) => {
        setBusy(project.root)
        postJson(TOGGLE_ROUTE, { project: project.root, on, sessionId })
          .then((report) => { if (report && report.projects) setState(report); else load() })
          .catch(() => load())
          .finally(() => setBusy(null))
      }
      return h('div', { className: 'dsh-aoci-wrap' },
        h('button', {
          type: 'button',
          className: `dsh-aoci-chip${open ? ' is-open' : ''}`,
          title: 'AOCI projects in this conversation',
          onClick: () => setOpen((v) => !v),
        },
        h(Lamp, { tone: onCount > 0 ? 'live' : 'idle' }),
        h('span', { className: 'dsh-aoci-label' }, 'AOCI'),
        h('span', { className: 'dsh-aoci-sum' }, projects.length ? `${onCount} of ${projects.length}` : 'no projects'),
        h('span', { className: `dsh-aoci-caret${open ? ' is-open' : ''}`, 'aria-hidden': 'true' }, '▾')),
        open ? h('div', { className: 'dsh-aoci-menu' },
          h('div', { className: 'dsh-aoci-head' }, 'Projects'),
          projects.length === 0
            ? h('div', { className: 'dsh-aoci-empty' }, 'No projects in repos.json')
            : projects.map((p) => h(Row, { key: p.root, project: p, busy: busy === p.root, onToggle: toggle })),
          state && state.panel ? h('a', { className: 'dsh-aoci-panel', href: state.panel.entry, target: '_blank', rel: 'noreferrer' },
            h('span', null, 'Status panel'), h('span', { className: 'dsh-aoci-arrow', 'aria-hidden': 'true' }, '↗')) : null,
        ) : null)
    }

    function Boundary(props) {
      try { return Panel(props || {}) } catch (error) {
        return h('span', { style: { fontSize: '11px', color: '#c05555' } }, 'AOCI: ' + String(error && error.message ? error.message : error))
      }
    }

    // ---- full AOCI view (conversation.view) ---------------------------------------------------
    function StatCard({ label, value, sub }) {
      return h('div', { className: 'av-card' },
        h('div', { className: 'av-k' }, label),
        h('div', { className: 'av-fig' }, value),
        sub ? h('div', { className: 'av-sub' }, sub) : null)
    }

    function Section({ title, right, children }) {
      return h('section', { className: 'av-section' },
        h('div', { className: 'av-sechead' }, h('h3', { className: 'av-h3' }, title), right ? h('span', { className: 'av-meta' }, right) : null),
        children)
    }

    function AociView({ sessionId }) {
      const [lang, setLang] = React.useState(() => { try { return localStorage.getItem(LANG_KEY) || 'zh' } catch { return 'zh' } })
      const [state, setState] = React.useState(null)
      const [selected, setSelected] = React.useState(null)
      const [cog, setCog] = React.useState(null)
      const [assets, setAssets] = React.useState(null)
      const [err, setErr] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [edit, setEdit] = React.useState(null)
      const dialogRef = React.useRef(null)
      const changeLang = (l) => { setLang(l); try { localStorage.setItem(LANG_KEY, l) } catch { /* ignore */ } }
      const t = (k, p) => tr(lang, k, p)

      const stateUrl = sessionId ? `${STATE_ROUTE}?sessionId=${encodeURIComponent(sessionId)}` : STATE_ROUTE
      React.useEffect(() => {
        getJson(stateUrl).then((s) => {
          setState(s)
          const list = s && Array.isArray(s.projects) ? s.projects : []
          const pick = list.find((p) => p.enabled) || list.find((p) => p.primary) || list[0]
          if (pick) setSelected(pick.serverName)
        }).catch((e) => setErr(String(e && e.message ? e.message : e)))
      }, [stateUrl])

      React.useEffect(() => {
        if (!selected) return
        let alive = true
        setCog(null); setAssets(null); setErr(null)
        getJson(`${COGNITION_ROUTE}?project=${encodeURIComponent(selected)}`).then((r) => { if (alive) { if (r && r.ok) setCog(r.cognition); else setErr(r && r.error) } }).catch((e) => alive && setErr(String(e && e.message ? e.message : e)))
        getJson(`${ASSETS_ROUTE}?project=${encodeURIComponent(selected)}`).then((r) => { if (alive && r && r.ok) setAssets(r.assets) }).catch(() => {})
        return () => { alive = false }
      }, [selected])

      // Native <dialog>.showModal() renders in the browser top layer: the backdrop covers the whole
      // window and no transformed ancestor can trap it (no react-dom portal needed).
      React.useEffect(() => {
        const dlg = dialogRef.current
        if (!dlg) return
        try {
          if (edit) {
            if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal() }
            else dlg.setAttribute('open', '')
          } else if (dlg.open) dlg.close()
        } catch { /* ignore */ }
      }, [edit])

      const projects = state && Array.isArray(state.projects) ? state.projects : []
      const toggle = (project) => {
        setBusy(true)
        postJson(TOGGLE_ROUTE, { project: project.root, on: !project.enabled, sessionId })
          .then((report) => { if (report && report.projects) setState(report) })
          .catch(() => {})
          .finally(() => setBusy(false))
      }
      const refreshAssets = () => { if (!selected) return; getJson(`${ASSETS_ROUTE}?project=${encodeURIComponent(selected)}`).then((r) => { if (r && r.ok) setAssets(r.assets) }).catch(() => {}) }
      const openEdit = (name) => {
        getJson(`${ASSET_FILE_ROUTE}?project=${encodeURIComponent(selected)}&name=${encodeURIComponent(name)}`).then((r) => {
          if (r && r.ok) setEdit({ name, text: r.text, sha256: r.sha256, bytes: r.bytes, backups: r.backups || [], busy: false, status: '' })
        }).catch(() => {})
      }
      const closeEdit = () => setEdit(null)
      const saveEdit = () => {
        if (!edit) return
        setEdit((e) => (e ? { ...e, busy: true, status: '' } : e))
        postJson(ASSETS_ROUTE, { project: selected, name: edit.name, text: edit.text, expectedSha256: edit.sha256 }).then((r) => {
          if (r && r.ok) { setEdit((e) => (e ? { ...e, busy: false, sha256: r.sha256, bytes: (r.lines ? undefined : e.bytes), status: t('saved') } : e)); refreshAssets() }
          else setEdit((e) => (e ? { ...e, busy: false, status: r && r.conflict ? t('conflict') : ((r && r.error) || t('saveFailed')) } : e))
        }).catch(() => setEdit((e) => (e ? { ...e, busy: false, status: t('saveFailed') } : e)))
      }
      const doRestore = (backup) => {
        if (!edit || !backup) return
        setEdit((e) => (e ? { ...e, busy: true } : e))
        postJson(ASSET_RESTORE_ROUTE, { project: selected, name: edit.name, backup }).then((r) => {
          if (r && r.ok) { openEdit(edit.name); refreshAssets() } else setEdit((e) => (e ? { ...e, busy: false, status: (r && r.error) || '' } : e))
        }).catch(() => setEdit((e) => (e ? { ...e, busy: false } : e)))
      }

      const current = projects.find((p) => p.serverName === selected)
      const m = cog && cog.metrics ? cog.metrics : null
      const alignedKey = m ? (m.aligned === true ? 'aligned' : m.aligned === false ? 'notAligned' : 'unknown') : 'unknown'

      const langToggle = h('div', { className: 'av-lang', role: 'group', 'aria-label': 'Language / 语言' },
        h('button', { type: 'button', className: `av-langbtn${lang === 'zh' ? ' is-on' : ''}`, 'aria-pressed': lang === 'zh', onClick: () => changeLang('zh') }, '中'),
        h('button', { type: 'button', className: `av-langbtn${lang === 'en' ? ' is-on' : ''}`, 'aria-pressed': lang === 'en', onClick: () => changeLang('en') }, 'EN'))

      const rail = h('nav', { className: 'av-rail', 'aria-label': 'AOCI projects' },
        h('div', { className: 'av-railhead' }, t('railProjects')),
        projects.length === 0
          ? h('div', { className: 'av-muted' }, t('noProjects'))
          : projects.map((p) => h('div', {
            key: p.root,
            className: `av-prow${p.serverName === selected ? ' is-sel' : ''}`,
            onClick: () => setSelected(p.serverName),
            role: 'button',
            tabIndex: 0,
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') setSelected(p.serverName) },
          },
          h(Lamp, { tone: p.lastError ? 'error' : p.enabled ? 'live' : 'idle' }),
          h('span', { className: 'av-pname', title: p.root }, p.name),
          h('button', {
            type: 'button',
            className: `dsh-aoci-sw${p.enabled ? ' is-on' : ''}`,
            role: 'switch',
            'aria-checked': p.enabled ? 'true' : 'false',
            'aria-label': `${p.name} ${p.enabled ? 'on' : 'off'}`,
            disabled: busy,
            onClick: (e) => { e.stopPropagation(); toggle(p) },
          }, h('span', { className: 'dsh-aoci-knob', 'aria-hidden': 'true' })))),)

      const renderEditor = () => {
        if (!edit) return null
        const lineNow = edit.text === '' ? 0 : edit.text.split('\n').length - (edit.text.endsWith('\n') ? 1 : 0)
        return h('div', { className: 'av-modal-back', onClick: (e) => { if (e.target === e.currentTarget) closeEdit() } },
          h('div', { className: 'av-modal' },
            h('div', { className: 'av-modal-head' },
              h('h3', { className: 'av-h3' }, t('editorTitle', { name: edit.name })),
              h('span', { className: 'av-meta' }, t('editorMeta', { n: lineNow, b: fmtBytes(edit.bytes) }))),
            h('div', { className: 'av-modal-body' },
              h('textarea', {
                className: 'av-editor',
                value: edit.text,
                spellCheck: false,
                onChange: (e) => setEdit((x) => (x ? { ...x, text: e.target.value } : x)),
              })),
            h('div', { className: 'av-modal-foot' },
              h('button', { type: 'button', className: 'av-btn primary', disabled: edit.busy, onClick: saveEdit }, t('save')),
              h('button', { type: 'button', className: 'av-btn ghost', disabled: edit.busy, onClick: closeEdit }, t('cancel')),
              h('div', { style: { flex: '1 1 auto' } }),
              edit.backups && edit.backups.length
                ? h('select', { className: 'av-select', disabled: edit.busy, defaultValue: '', onChange: (e) => { const v = e.target.value; e.target.value = ''; if (v) doRestore(v) } },
                  h('option', { value: '' }, t('backupsLabel') + ' (' + edit.backups.length + ')'),
                  edit.backups.map((b) => h('option', { key: b.file, value: b.file }, b.at)))
                : h('span', { className: 'av-muted' }, t('noBackups'))),
            edit.status ? h('div', { className: 'av-muted av-dialog-status' }, edit.status) : null))
      }

      let main
      if (!state) main = h('div', { className: 'av-muted av-pad' }, t('loadingState'))
      else if (err) main = h('div', { className: 'av-error av-pad' }, t('errorPrefix') + err)
      else if (!cog) main = h('div', { className: 'av-muted av-pad' }, t('loadingCognition'))
      else if (!cog.hasIndex) main = h('div', { className: 'av-muted av-pad' }, t('noIndex'))
      else {
        const degraded = cog.degraded
        const dirMax = cog.dirs && cog.dirs.length ? Math.max(...cog.dirs.map((d) => d.count)) : 1
        const budgetSub = m.budgetStatus ? (m.budgetStatus === 'healthy' ? t('stHealthy') : m.budgetStatus) : t('unknown')
        main = h('div', { className: 'av-main' },
          h('header', { className: 'av-header' },
            h('div', { className: 'av-hleft' },
              h('h2', { className: 'av-title' }, (current && current.name) || (cog.repo ? cog.repo.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : 'AOCI')),
              m.project ? h('div', { className: 'av-desc' }, m.project) : null,
              h('div', { className: 'av-path' }, cog.repo)),
            h('div', { className: 'av-right' },
              langToggle,
              h('div', { className: 'av-status' },
                h(Lamp, { tone: m.aligned === true ? 'live' : m.aligned === false ? 'error' : 'idle' }),
                h('span', null, t(alignedKey)))),),

          degraded ? h('div', { className: 'av-degraded' }, cog.reason) : null,

          h('div', { className: 'av-stats' },
            h(StatCard, { label: t('entries'), value: String(m.entryCount ?? '—'), sub: m.sourceCount != null ? t('blindOf', { b: m.blindSpots, s: m.sourceCount }) : t('sourcesUnknown') }),
            h(StatCard, { label: t('coverage'), value: m.coveragePct != null ? m.coveragePct + '%' : '—', sub: t('entriesPerSources') }),
            h(StatCard, { label: t('sCoverage'), value: m.sPct != null ? m.sPct + '%' : '—', sub: t('constraintsN', { p: m.sPresent, e: m.sEntries }) }),
            h(StatCard, { label: t('budget'), value: m.budgetPct != null ? m.budgetPct + '%' : '—', sub: budgetSub })),

          h('div', { className: 'av-cols' },
            h(Section, { title: t('changeLedger'), right: t('commits', { n: cog.commits.length }) },
              cog.commits.length === 0 ? h('div', { className: 'av-muted' }, t('noCommits')) :
                h('div', { className: 'av-list' }, cog.commits.map((cm) => h('div', { key: cm.hash, className: 'av-lrow' },
                  h('span', { className: 'av-mono' }, shortSha(cm.hash)),
                  h('span', { className: 'av-lsub', title: cm.subject }, cm.subject || t('noSubject')),
                  h('span', { className: 'av-num' }, t('ledgerCount', { n: cm.changed })))))),
            h(Section, { title: t('constraints'), right: t('withS', { n: cog.constraints.length }) },
              cog.constraints.length === 0 ? h('div', { className: 'av-muted' }, t('noConstraints')) :
                h('div', { className: 'av-list av-scroll' }, cog.constraints.slice(0, 40).map((c) => h('div', { key: c.id, className: 'av-lrow' },
                  h('span', { className: 'av-tag' }, c.tags),
                  h('span', { className: 'av-lsub', title: c.id }, c.id)))))),

          h(Section, { title: t('directoryMap'), right: t('dirsN', { n: cog.dirs.length }) },
            h('div', { className: 'av-list' }, cog.dirs.slice(0, 24).map((d, i) => h('div', { key: d.dir, className: 'av-drow' },
              h('span', { className: 'av-dname', title: d.dir }, d.dir),
              h('span', { className: 'av-bar-track' }, h('span', { className: `av-bar-fill${i === 0 ? ' is-top' : ''}`, style: { width: Math.max(4, Math.round((d.count / dirMax) * 100)) + '%' } })),
              h('span', { className: 'av-num' }, d.count + ' · S' + d.sCount))))),

          h(Section, { title: t('indexAssets') },
            h('div', { className: 'av-table' },
              (cog.assets || []).map((a) => h('div', { key: a.path, className: 'av-trow' },
                h('span', { className: `av-dot ${a.exists ? (a.missing ? 'is-warn' : 'is-ok') : 'is-off'}` }),
                h('span', { className: 'av-mono av-tpath', title: a.path }, a.path),
                h('span', { className: 'av-lsub' }, a.use),
                h('span', { className: 'av-num' }, a.exists ? fmtBytes(a.size) : t('missing')))))),

          assets && assets.length ? h(Section, { title: t('managedFiles'), right: t('readOnly') },
            h('div', { className: 'av-table' },
              assets.map((f) => h('div', { key: f.name, className: 'av-trow' },
                h('span', { className: `av-dot ${f.exists ? 'is-ok' : 'is-off'}` }),
                h('span', { className: 'av-mono av-tpath' }, f.name),
                h('span', { className: 'av-lsub' }, f.exists ? t('linesEol', { n: f.lines, eol: f.eol, size: fmtBytes(f.bytes) }) : t('missing')),
                h('span', { className: 'av-mono av-sha', title: f.sha256 || '' }, f.exists ? String(f.sha256 || '').slice(0, 12) : '—'),
                f.exists ? h('button', { type: 'button', className: 'av-linkbtn', onClick: () => openEdit(f.name) }, t('edit')) : h('span', { className: 'av-sha' }))))) : null,

          edit ? renderEditor() : null,

          h('div', { className: 'av-foot' }, h('span', { className: 'av-muted' },
            t('foot', { m: cog.degraded ? t('modeDegraded') : t('modeGoverned'), s: m.scopeIndex ?? '—', p: m.pendingTransactions ?? '—' }))))
      }

      return h('div', { className: `av-root${edit ? ' is-editing' : ''}` }, h('div', { className: 'av-shell' }, rail, main), renderEditor())
    }

    class ViewErrorBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) { return { error } }
      componentDidCatch(error) { try { console.error('[dsh-aoci] view error', error) } catch { /* ignore */ } }
      render() {
        if (this.state.error) {
          return h('div', { className: 'av-pad av-error' }, 'AOCI view error: ' + String(this.state.error && this.state.error.message ? this.state.error.message : this.state.error))
        }
        return this.props.children
      }
    }

    function ViewBoundary(props) {
      try { return h(ViewErrorBoundary, null, h(AociView, { sessionId: props && props.sessionId })) } catch (error) {
        return h('div', { style: { padding: 24, fontSize: 13, color: '#c05555' } }, 'AOCI view: ' + String(error && error.message ? error.message : error))
      }
    }

    // ---- styles -------------------------------------------------------------------------------
    const css = `
.dsh-aoci-wrap { position: relative; display: inline-flex; }
.dsh-aoci-chip { appearance: none; display: inline-flex; align-items: center; gap: 6px;
  height: 28px; padding: 0 8px; border-radius: 8px; cursor: pointer; white-space: nowrap;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.12));
  background: transparent; color: var(--dsw-alias-label-secondary, #9b9b9b);
  font: inherit; font-size: 12px; line-height: 1; }
.dsh-aoci-chip:hover { color: var(--dsw-alias-label-primary, #ececec); background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,.04)); }
.dsh-aoci-chip.is-open { background: var(--dsw-alias-bg-layer-2, rgba(255,255,255,.06)); color: var(--dsw-alias-label-primary, #ececec); }
.dsh-aoci-label { font-weight: 500; letter-spacing: .01em; }
.dsh-aoci-sum { color: var(--dsw-alias-label-tertiary, #7a7a7a); font-variant-numeric: tabular-nums; }
.dsh-aoci-caret { font-size: 9px; color: var(--dsw-alias-label-tertiary, #7a7a7a); transition: transform .12s cubic-bezier(.2,.6,.3,1); }
.dsh-aoci-caret.is-open { transform: rotate(180deg); }
.dsh-aoci-lamp { width: 6px; height: 6px; border-radius: 2px; flex: none; background: #6b6b6b; }
.dsh-aoci-lamp.is-live { background: #5fbf8f; box-shadow: 0 0 0 1px rgba(95,191,143,.25); }
.dsh-aoci-lamp.is-error { background: #c05555; }
.dsh-aoci-menu { position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 40; width: 268px; padding: 6px;
  border-radius: 12px; border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.12));
  background: var(--dsh-surface, #1b1b1c); box-shadow: 0 10px 28px rgba(0,0,0,.4); }
.dsh-aoci-head { font-size: 11px; color: var(--dsw-alias-label-tertiary, #7a7a7a); padding: 4px 8px 6px; }
.dsh-aoci-empty { font-size: 12px; color: var(--dsw-alias-label-tertiary, #7a7a7a); padding: 6px 8px 10px; }
.dsh-aoci-row { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 8px; border-radius: 8px; }
.dsh-aoci-row:hover { background: rgba(255,255,255,.04); }
.dsh-aoci-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 12px; color: var(--dsw-alias-label-primary, #ececec); }
.dsh-aoci-count { font-size: 11px; color: var(--dsw-alias-label-tertiary, #7a7a7a); font-variant-numeric: tabular-nums; }
.dsh-aoci-sw { appearance: none; position: relative; width: 26px; height: 14px; flex: none; cursor: pointer;
  border-radius: 7px; border: 1px solid rgba(255,255,255,.16); background: rgba(255,255,255,.06); padding: 0;
  transition: background-color .12s cubic-bezier(.2,.6,.3,1), border-color .12s cubic-bezier(.2,.6,.3,1); }
.dsh-aoci-sw.is-on { background: rgba(95,191,143,.35); border-color: rgba(95,191,143,.55); }
.dsh-aoci-sw:disabled { opacity: .5; cursor: default; }
.dsh-aoci-sw:focus-visible { outline: 2px solid #5fbf8f; outline-offset: 2px; }
.dsh-aoci-knob { position: absolute; top: 1px; left: 1px; width: 10px; height: 10px; border-radius: 5px;
  background: #d8d8d8; transition: left .12s cubic-bezier(.2,.6,.3,1), background-color .12s cubic-bezier(.2,.6,.3,1); }
.dsh-aoci-sw.is-on .dsh-aoci-knob { left: 13px; background: #eaf6f0; }
.dsh-aoci-panel { display: flex; align-items: center; justify-content: space-between; gap: 8px;
  margin-top: 4px; padding: 8px; border-top: 1px solid rgba(255,255,255,.08);
  font-size: 12px; color: var(--dsw-alias-label-secondary, #9b9b9b); text-decoration: none; border-radius: 8px; }
.dsh-aoci-panel:hover { color: var(--dsw-alias-label-primary, #ececec); background: rgba(255,255,255,.04); }
.dsh-aoci-arrow { color: var(--dsw-alias-label-tertiary, #7a7a7a); }

/* full AOCI view */
.av-root { position: relative; height: 100%; min-height: 0; }
.av-root.is-editing .av-shell { visibility: hidden; }
.av-shell { display: flex; gap: 24px; align-items: flex-start; padding: 24px; height: 100%; box-sizing: border-box;
  color: var(--dsw-alias-label-primary, #ececec); font: 13px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; overflow: auto; }
.av-rail { width: 256px; flex: none; }
.av-railhead { font-size: 11px; color: #7a7a7a; padding: 0 8px 8px; }
.av-prow { display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 8px; border-radius: 8px; cursor: pointer; }
.av-prow:hover { background: rgba(255,255,255,.04); }
.av-prow.is-sel { background: rgba(255,255,255,.06); box-shadow: inset 0 0 0 1px rgba(255,255,255,.08); }
.av-pname { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.av-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 24px; }
.av-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.av-hleft { min-width: 0; }
.av-title { margin: 0; font-size: 18px; font-weight: 600; line-height: 1.3; }
.av-desc { font-size: 12px; color: #9b9b9b; margin-top: 6px; max-width: 720px;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.av-path { font-size: 12px; color: #7a7a7a; margin-top: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.av-right { display: flex; align-items: center; gap: 12px; flex: none; }
.av-lang { display: inline-flex; border: 1px solid rgba(255,255,255,.12); border-radius: 8px; overflow: hidden; }
.av-langbtn { appearance: none; border: 0; background: transparent; color: #8a8a8a; font: inherit; font-size: 11px;
  padding: 3px 8px; cursor: pointer; line-height: 1.4; }
.av-langbtn.is-on { background: rgba(255,255,255,.08); color: #ececec; }
.av-langbtn:focus-visible { outline: 2px solid #5fbf8f; outline-offset: -2px; }
.av-status { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: #9b9b9b; white-space: nowrap; }
.av-degraded { font-size: 12px; color: #b9a06a; background: rgba(185,160,106,.08); border: 1px solid rgba(185,160,106,.22);
  border-radius: 12px; padding: 12px 14px; }
.av-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.av-card { border: 1px solid rgba(255,255,255,.10); border-radius: 12px; padding: 16px; }
.av-k { font-size: 11px; color: #7a7a7a; }
.av-fig { font-size: 28px; font-weight: 600; font-variant-numeric: tabular-nums; margin-top: 6px; letter-spacing: -.01em; }
.av-sub { font-size: 11px; color: #8a8a8a; margin-top: 4px; }
.av-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
.av-section { display: flex; flex-direction: column; gap: 8px; }
.av-sechead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.av-h3 { margin: 0; font-size: 12px; font-weight: 500; color: #cfcfcf; }
.av-meta { font-size: 11px; color: #7a7a7a; font-variant-numeric: tabular-nums; }
.av-list { display: flex; flex-direction: column; border-top: 1px solid rgba(255,255,255,.06); }
.av-scroll { max-height: 288px; overflow: auto; }
.av-lrow { display: flex; align-items: center; gap: 12px; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,.06); font-size: 12px; }
.av-lsub { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #b4b4b4; }
.av-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #8a8a8a; font-size: 11px; }
.av-num { font-variant-numeric: tabular-nums; color: #9b9b9b; font-size: 11px; white-space: nowrap; }
.av-tag { font-family: ui-monospace, monospace; font-size: 10px; color: #9b9b9b; border: 1px solid rgba(255,255,255,.12);
  border-radius: 4px; padding: 1px 5px; flex: none; }
.av-drow { display: flex; align-items: center; gap: 12px; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,.06); font-size: 12px; }
.av-dname { width: 160px; flex: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, monospace; color: #b4b4b4; font-size: 11px; }
.av-bar-track { flex: 1 1 auto; height: 6px; background: rgba(255,255,255,.06); border-radius: 3px; overflow: hidden; }
.av-bar-fill { display: block; height: 6px; background: #565656; border-radius: 3px; }
.av-bar-fill.is-top { background: #5fbf8f; }
.av-table { display: flex; flex-direction: column; border-top: 1px solid rgba(255,255,255,.06); }
.av-trow { display: flex; align-items: center; gap: 12px; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,.06); font-size: 12px; }
.av-tpath { flex: none; width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.av-sha { flex: none; width: 96px; text-align: right; }
.av-dot { width: 6px; height: 6px; border-radius: 2px; flex: none; background: #6b6b6b; }
.av-dot.is-ok { background: #5fbf8f; }
.av-dot.is-warn { background: #b9a06a; }
.av-dot.is-off { background: #4a4a4a; }
.av-foot { padding-top: 8px; border-top: 1px solid rgba(255,255,255,.06); }
.av-muted { color: #7a7a7a; font-size: 12px; }
.av-pad { padding: 24px; }
.av-error { color: #c05555; font-size: 12px; }
.av-linkbtn { appearance: none; border: 0; background: transparent; color: #9b9b9b; font: inherit; font-size: 11px; cursor: pointer; padding: 2px 8px; border-radius: 6px; white-space: nowrap; flex: none; }
.av-linkbtn:hover { color: #ececec; background: rgba(255,255,255,.06); }
.av-modal-back { position: absolute; inset: 0; background: rgba(0,0,0,.55); display: flex; align-items: center; justify-content: center; z-index: 80; }
.av-editor-panel { display: flex; flex-direction: column; gap: 8px; border: 1px solid rgba(255,255,255,.12); border-radius: 12px; padding: 12px; background: #181819; }
.av-dialog { width: min(920px, 92vw); max-height: 88vh; padding: 0; margin: auto; border: 1px solid rgba(255,255,255,.12); border-radius: 14px;
  background: #1b1b1c; color: #ececec; box-shadow: 0 24px 72px rgba(0,0,0,.6); overflow: hidden; }
.av-dialog[open] { display: flex; flex-direction: column; }
.av-dialog::backdrop { background: rgba(0,0,0,.55); }
.av-dialog-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 16px 16px 8px; }
.av-dialog-body { padding: 0 16px; }
.av-dialog-foot { display: flex; align-items: center; gap: 8px; padding: 12px 16px 16px; }
.av-dialog-status { padding: 0 16px 12px; }
.av-modal { width: min(920px, 92vw); max-width: calc(100% - 48px); max-height: 88vh; display: flex; flex-direction: column; background: #1b1b1c;
  border: 1px solid rgba(255,255,255,.12); border-radius: 14px; box-shadow: 0 20px 60px rgba(0,0,0,.5); overflow: hidden; }
.av-modal-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 16px 16px 8px; }
.av-modal-body { padding: 0 16px; }
.av-editor { flex: none; width: 100%; box-sizing: border-box; margin: 0; height: 40vh; min-height: 240px; resize: vertical; background: #151516; color: #dcdcdc;
  border: 1px solid rgba(255,255,255,.10); border-radius: 10px; padding: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; overflow: auto; }
.av-editor:focus-visible { outline: 2px solid #5fbf8f; outline-offset: -1px; }
.av-modal-foot { display: flex; align-items: center; gap: 8px; padding: 0; }
.av-btn { appearance: none; font: inherit; font-size: 12px; padding: 6px 14px; border-radius: 8px; cursor: pointer; border: 1px solid transparent; white-space: nowrap; flex: none; }
.av-btn.primary { background: #5fbf8f; color: #10241a; font-weight: 500; }
.av-btn.primary:hover { background: #6fca9a; }
.av-btn.ghost { background: transparent; border-color: rgba(255,255,255,.14); color: #cfcfcf; }
.av-btn.ghost:hover { background: rgba(255,255,255,.06); }
.av-btn:disabled { opacity: .5; cursor: default; }
.av-select { appearance: none; background: #151516; color: #cfcfcf; border: 1px solid rgba(255,255,255,.14); border-radius: 8px; padding: 6px 10px; font: inherit; font-size: 12px; }
.av-select:focus-visible { outline: 2px solid #5fbf8f; outline-offset: -1px; }
`

    const apply = (ctx) => {
      try {
        if (typeof document !== 'undefined' && !document.getElementById('dsh-aoci-styles')) {
          const style = document.createElement('style')
          style.id = 'dsh-aoci-styles'
          style.textContent = css
          document.head.appendChild(style)
        }
      } catch { /* non-DOM host */ }
      const slots = ctx.slots
      slots.inject('conversation.input.left', () => slots.register({
        name: 'conversation.input.left',
        id: 'dsh-aoci/control',
        order: 87,
        label: () => 'AOCI',
        inject: (sessionId) => ({ sessionId }),
      }, Boundary))
      try {
        slots.inject('conversation.view', () => slots.register({
          name: 'conversation.view',
          id: 'dsh-aoci/view',
          order: 30,
          label: 'AOCI',
          inject: (sessionId) => ({ sessionId }),
        }, ViewBoundary))
      } catch { /* view slot unavailable in this build: the composer control still works */ }
    }

    return { inject: ['slots'], apply }
  },
})

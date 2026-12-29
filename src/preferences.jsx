import React from 'react'

const key = 'dsh-command-translator.v1'
const defaults = { aiEnabled: true, autoSummary: true, showRisk: true, direct: '', purpose: '' }

export function createPreferences() {
  let state = defaults
  const listeners = new Set()
  try {
    const saved = JSON.parse(window.localStorage.getItem(key))
    state = Object.fromEntries(Object.entries(defaults).map(([field, fallback]) =>
      [field, typeof saved?.[field] === typeof fallback ? saved[field] : fallback]))
  } catch { /* 禁用本地存储时，仍可使用本次窗口内的设置。 */ }

  function update(patch) {
    state = { ...state, ...patch }
    try { window.localStorage.setItem(key, JSON.stringify(state)) } catch { /* 只在内存中保留偏好 */ }
    for (const notify of listeners) notify()
  }

  function subscribe(notify) {
    listeners.add(notify)
    return () => listeners.delete(notify)
  }

  return { update, use: () => React.useSyncExternalStore(subscribe, () => state) }
}

export function Preferences({ store, models }) {
  const settings = store.use()
  const [items, setItems] = React.useState([])
  const [status, setStatus] = React.useState('')
  const [revision, setRevision] = React.useState(0)
  React.useEffect(() => {
    let active = true
    setStatus('正在读取可用模型…')
    models().then(list => {
      if (!active) return
      setItems(list)
      setStatus(list.length ? '' : '暂未发现可选模型，可先跟随当前会话。')
    }).catch(() => {
      if (active) setStatus('无法读取模型列表，可稍后刷新。')
    })
    return () => { active = false }
  }, [revision, models])

  function toggle(field, label) {
    return <label><span>{label}</span><input type="checkbox" role="switch" checked={settings[field]}
      onChange={event => store.update({ [field]: event.target.checked })} /></label>
  }
  function select(field, label) {
    const current = settings[field]
    return <label><span>{label}</span>
      <select value={current} onChange={event => store.update({ [field]: event.target.value })}>
        <option value="">跟随当前会话</option>
        {current && !items.some(item => JSON.stringify(item) === current) &&
          <option value={current}>已选模型暂不可用</option>}
        {items.map(item => <option value={JSON.stringify(item)} key={JSON.stringify(item)}>
          {item.model} · {item.provider}
        </option>)}
      </select>
    </label>
  }

  return <div className="dct-settings">
    <div className="dct-section">命令卡片</div>
    {toggle('showRisk', '显示风险提示')}
    {toggle('aiEnabled', '使用模型补充解释')}
    {settings.aiEnabled && <>
      {toggle('autoSummary', '自动翻译运行中无法识别的命令')}
      <div className="dct-section">模型选择
        <button type="button" onClick={() => setRevision(v => v + 1)}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M14 7a6 6 0 1 0-1.5 5M14 2.5V7H9.5" />
          </svg>刷新列表
        </button>
      </div>
      {select('direct', '命令摘要与操作说明')}
      {select('purpose', '执行目的分析')}
      {status && <p role="status">{status}</p>}
      <p>能明确识别的只读命令优先在本地解释，点“模型补充”可获取模型说明。其他命令展开时自动补充。</p>
      <p>模型请求会消耗额度。操作说明只发送脱敏命令和工具名。自动摘要和目的分析还包含描述。目的分析会附上命令前最近一条用户消息的文字。命令输出保留在本地。</p>
      <p>脱敏可能有遗漏。处理敏感项目时，可关闭模型解释，仅使用本地规则。</p>
    </>}
    {!settings.aiEnabled && <p>仅使用本地规则，不发送模型请求。</p>}
    <p>设置在本机即时生效。风险提示仅供参考，停用插件可恢复原有视图。</p>
  </div>
}

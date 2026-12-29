import React from 'react'

const statusLabels = {
  preparing: '准备中', running: '运行中', success: '已完成', error: '执行失败',
  stopped: '已停止', background: '已转入后台', done: '已返回',
}

const riskLabels = {
  read: '只读', run: '执行', write: '修改', service: '服务变更',
  danger: '高风险', unknown: '待核对',
}

const paths = {
  preparing: 'M8 4v4l3 2 M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13',
  running: 'M14 8a6 6 0 1 1-6-6',
  success: 'm2.5 8 3.6 3.6L13.5 4',
  error: 'M4 4l8 8M12 4l-8 8',
  stopped: 'M3.5 3.5h9v9h-9z',
  background: 'M6 3h7v7M13 3 7 9M3 6v7h7',
  done: 'm2 4 4 4-4 4m6 0h6',
  more: 'm6 3.5 4.5 4.5L6 12.5',
  why: 'M6.5 2c.8 4.4 1.8 5.4 6 6-4.2.7-5.2 1.7-6 6-.7-4.3-1.7-5.3-5.5-6 3.8-.6 4.8-1.6 5.5-6ZM13 1v4m-2-2h4',
}

function Icon({ name }) {
  return (
    <svg className={`dct-icon dct-${name}`} width="16" height="16" viewBox="0 0 16 16"
      fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}

// 卡片以会话和调用 ID 为 key。折叠正文保留已生成的解释，不因状态变化重复请求。
function useExplanation(explain, level, automatic) {
  const [result, setResult] = React.useState({})
  const requested = React.useRef(false)
  const run = React.useCallback(async () => {
    requested.current = true
    setResult({ loading: true })
    try {
      const text = (await explain(level))?.trim()
      if (!text) throw new Error('模型未返回解释')
      setResult({ text })
    } catch (error) {
      setResult({ error: error?.message || '暂时无法生成解释' })
    }
  }, [explain, level])

  React.useEffect(() => {
    if (automatic && !requested.current) run()
  }, [automatic, run])
  return { ...result, run }
}

function RequestError({ request, label }) {
  if (!request.error) return null
  return (
    <div className="dct-note" role="status">
      {request.error}
      <button type="button" className="dct-link" onClick={request.run}>重新{label}</button>
    </div>
  )
}

function OriginalText({ label, value, output = false, cleanOutput = null }) {
  const [open, setOpen] = React.useState(false)
  const [showRaw, setShowRaw] = React.useState(false)
  const [feedback, setFeedback] = React.useState('')
  React.useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(''), 2400)
    return () => clearTimeout(timer)
  }, [feedback])

  async function copy() {
    try {
      await window.navigator.clipboard.writeText(value)
      setFeedback('已复制')
    } catch {
      setFeedback('请手动选择并复制')
    }
  }

  return (
    <div className="dct-original">
      <div className="dct-line">
        <button type="button" className="dct-reveal" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="more" />{label}
        </button>
        {open && (
          <button type="button" className="dct-link" onClick={copy} aria-live="polite">
            {feedback || (cleanOutput === null ? '复制' : '复制原文')}
          </button>
        )}
      </div>
      {open && <pre tabIndex={0} aria-label={label} className={output ? 'dct-output' : ''}>
        {showRaw ? value : cleanOutput ?? value}
      </pre>}
      {open && cleanOutput !== null && (
        <div className="dct-note dct-line">
          <span>PowerShell 受限语言提示 ×2，可能来自编码初始化。</span>
          <button type="button" className="dct-link" aria-pressed={showRaw} onClick={() => setShowRaw(!showRaw)}>
            {showRaw ? '合并重复提示' : '查看完整输出'}
          </button>
        </div>
      )}
    </div>
  )
}

function purposeText(text, explanation, title) {
  if (!text) return ''
  const normalize = s => s.replace(/^(?:为了?|便于|以便|目的是|可能是为了)/, '').replace(/[\s\p{P}]/gu, '').toLowerCase()
  const purpose = normalize(text)
  if ([explanation, title].some(s => s && normalize(s) === purpose)) return '暂时无法推断更具体的目的。'
  return text
}

export function CommandCard({
  toolName, command, description, status, output, cleanOutput, exitCode, inspect, expanded, onToggle,
  analysis, explain, showRisk = true, aiEnabled, autoSummary = status === 'running',
}) {
  const { summary, detail, risk, warnings, confident } = analysis
  const preparing = status === 'preparing'
  const open = !preparing && expanded
  const canAsk = aiEnabled && Boolean(command) && !preparing
  const shell = toolName === 'pwsh' ? 'PowerShell' : toolName === 'bash' ? 'Bash' : toolName
  const chinese = /\p{Script=Han}/u.test(description || '')
  // 已识别的敏感操作不能被智能体自行填写的描述或模型解释替换。
  const preferRule = confident || ['danger', 'service', 'write'].includes(risk)
  const brief = useExplanation(explain, 'A', canAsk && autoSummary && !preferRule && !chinese)
  const instant = confident && risk === 'read' && detail && detail.length <= 90
  const body = useExplanation(explain, 'B', canAsk && open && !instant)
  const reason = useExplanation(explain, 'C', false)
  const fallback = (chinese && description) || (canAsk && brief.text) || summary
  const title = preparing ? (chinese ? description : '准备 ' + shell + ' 命令') : preferRule ? summary : fallback
  const state = status === 'error' && exitCode != null ? `失败 · ${exitCode}` : statusLabels[status]
  const stateIconOnly = status === 'success' || status === 'done'
  const explanation = canAsk && body.text
  const operation = explanation || detail || title

  return (
    <div className="dct-card" data-risk={showRisk && !preparing ? risk : undefined}>
      <button type="button" className="dct-header" aria-expanded={preparing ? undefined : open}
        disabled={preparing} onClick={onToggle} title={title || shell}>
        <span className="dct-state" data-status={status}>
          <Icon name={status} />
          <span className={stateIconOnly ? 'dct-sr' : ''}>{state}</span>
        </span>
        <span className="dct-title">{title || shell}</span>
        {showRisk && !preparing && <span className="dct-risk">{riskLabels[risk]}</span>}
        {!preparing && <Icon name="more" />}
      </button>
      {open && (
        <div className="dct-panel">
          <div className="dct-body">
            <div className="dct-line dct-note">
              <span>{shell} · {explanation ? '模型解释' : '本地解析'}</span>
              {canAsk && instant && !body.loading && !body.text && !body.error &&
                <button type="button" className="dct-link" onClick={body.run}>模型补充</button>}
              {inspect && <button type="button" className="dct-link" onClick={() => inspect()}>查看调用详情</button>}
            </div>
            <div className="dct-paragraph" aria-live="polite">{operation}</div>
            {canAsk && body.loading && <div className="dct-note" role="status">正在补充操作说明…</div>}
            {canAsk && <RequestError request={body} label="生成说明" />}
            {showRisk && warnings.length > 0 && (
              <div className="dct-warning">
                <strong>风险提示</strong>
                {warnings.map((warning, index) => <div key={index}>{warning}</div>)}
              </div>
            )}
            {canAsk && (
              <div className="dct-why-box">
                {reason.text ? (
                  <>
                    <div className="dct-note">执行目的（推测）</div>
                    <div className="dct-paragraph" role="status">{purposeText(reason.text, operation, title)}</div>
                  </>
                ) : !reason.error && (
                  <button type="button" className="dct-link" disabled={reason.loading} onClick={reason.run}
                    title="结合这条命令和相关任务上下文，单独请求模型分析">
                    <Icon name={reason.loading ? 'running' : 'why'} />
                    {reason.loading ? '正在分析执行目的…' : '为什么执行这条命令？'}
                  </button>
                )}
                <RequestError request={reason} label="分析目的" />
              </div>
            )}
          </div>
          {command && <OriginalText label="原始命令" value={command} />}
          {output && <OriginalText label={status === 'background' ? '启动回执' : '执行输出'}
            value={output} cleanOutput={cleanOutput} output />}
        </div>
      )}
    </div>
  )
}

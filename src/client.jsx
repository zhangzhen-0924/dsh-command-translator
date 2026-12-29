import React from 'react'
import { CommandCard } from './card.jsx'
import style from './card.css'
import preferencesStyle from './preferences.css'
import { createPreferences, Preferences } from './preferences.jsx'
import { toolNames, viewData } from './tools.js'
import { remote, packageName } from './remote.js'

export const inject = ['remote', 'slots']

function register(ctx, signal) {
  const styleElement = document.createElement('style')
  styleElement.textContent = style + '\n' + preferencesStyle
  document.head.append(styleElement)
  ctx.effect(() => () => styleElement.remove())
  const store = createPreferences()
  const api = ctx.remote.commandTranslator
  const models = async () => {
    const result = await api.models(signal)
    if (!result.ok) throw new Error('读取模型失败')
    return result.value
  }

  function Row({ sessionId, callId, toolName, block, phase, useDisclosure, inspect }) {
    const state = store.use()
    const { expanded, toggle } = useDisclosure()
    const data = React.useMemo(() => viewData(toolName, phase, block), [toolName, phase, block])
    const explain = React.useCallback(async level => {
      const selected = level === 'C' ? state.purpose : state.direct
      const request = { sessionId, callId, level, route: selected ? JSON.parse(selected) : null }
      let result
      try { result = await api.explain(request, signal) } catch { /* 不向界面暴露请求错误详情。 */ }
      if (!result?.ok) throw new Error('未连接到解释服务，请稍后重试')
      if (result.value.error) throw new Error(result.value.error)
      return result.value.text
    }, [sessionId, callId, state])
    const key = JSON.stringify([sessionId, callId, state.aiEnabled, state.direct, state.purpose])
    return <CommandCard key={key} {...data} inspect={inspect} expanded={expanded} onToggle={toggle}
      explain={explain} aiEnabled={state.aiEnabled && Boolean(sessionId && data.command)}
      autoSummary={state.autoSummary && phase === 'start'} showRisk={state.showRisk} />
  }

  const Settings = () => <Preferences store={store} models={models} />
  ctx.slots.inject('plugins.bundle.config', () =>
    ctx.slots.register({ name: 'plugins.bundle.config', key: packageName }, Settings))
  for (const key of toolNames()) {
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register({ name: 'tool.call.toolview', key, priority: -10 }, Row))
  }
}

export async function apply(ctx) {
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  const unmount = await ctx.remote.$mount(remote)
  const ui = ctx.inject(['remote.commandTranslator', 'slots'], child => register(child, lifetime.signal))
  try { await ui } catch (error) {
    await ui.dispose()
    await unmount()
    throw error
  }
  return async () => {
    lifetime.abort()
    await ui.dispose()
    await unmount()
  }
}

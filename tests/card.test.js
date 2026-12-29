import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'
import { transformSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'

// 只转换本插件的 JSX，组件和测试进程共用同一个 React 实例。
const cardFile = new URL('../src/card.jsx', import.meta.url)
const hook = registerHooks({
  load(url, context, nextLoad) {
    if (url !== cardFile.href) return nextLoad(url, context)
    const source = transformSync(readFileSync(cardFile, 'utf8'), { loader: 'jsx' }).code
    return { source, format: 'module', shortCircuit: true }
  },
})
const { CommandCard } = await import('../src/card.jsx')
hook.deregister()

const { window } = new JSDOM('<!doctype html><div id="root"></div>')
globalThis.window = window
globalThis.document = window.document
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
after(() => window.close())

const local = {
  summary: '读取配置文件', detail: '读取文件的全部内容。', risk: 'read', warnings: [], confident: true,
}

async function mount(t, overrides = {}) {
  const container = document.getElementById('root')
  const root = createRoot(container)
  const calls = []
  const props = {
    id: 'session/1', toolName: 'pwsh', status: 'running',
    command: 'Get-Content config.ini', description: 'Read config', output: '',
    expanded: false, aiEnabled: true, analysis: local,
    explain: async level => {
      calls.push(level)
      return { A: '检查配置', B: '读取配置项。', C: '可能是为了核对配置。' }[level]
    },
    onToggle() {
      props.expanded = !props.expanded
      draw()
    },
    ...overrides,
  }
  function draw() {
    const card = React.createElement(CommandCard, { ...props, key: props.id })
    root.render(React.createElement(React.StrictMode, null, card))
  }
  const update = async changes => {
    Object.assign(props, changes)
    await act(async () => draw())
  }
  const click = async text => {
    const button = [...container.querySelectorAll('button')].find(el => el.textContent.includes(text))
    assert.ok(button, `未找到按钮 ${text}`)
    await act(async () => button.click())
  }
  t.after(() => act(async () => root.unmount()))
  await update({})
  return { update, calls, click, container }
}

test('只读命令展开立即显示本地 B，按需补充模型 B 或 C，折叠和状态切换不重复调用', async t => {
  const view = await mount(t, { status: 'preparing', description: '正在准备读取' })
  const { container, update, calls, click } = view
  assert.equal(container.querySelector('button').disabled, true)
  assert.match(container.textContent, /正在准备读取/)
  assert.doesNotMatch(container.textContent, /只读/)
  await update({ status: 'running' })
  assert.match(container.textContent, /读取配置文件/)
  assert.deepEqual(calls, [])
  await click('读取配置文件')
  assert.match(container.textContent, /读取文件的全部内容。/)
  assert.deepEqual(calls, [])
  await click('模型补充')
  assert.deepEqual(calls, ['B'])
  assert.match(container.textContent, /读取配置项。/)
  await click('为什么执行')
  assert.match(container.textContent, /可能是为了核对配置。/)
  await click('读取配置文件')
  await update({ status: 'success' })
  await click('读取配置文件')
  assert.deepEqual(calls, ['B', 'C'])
  await update({ id: 'other/1', expanded: false })
  assert.doesNotMatch(container.textContent, /可能是为了核对配置。/)
})

test('模型目的与操作雷同时不重复展示，折叠后的输出仍能查看并复制原文', async t => {
  const output = '正常内容\r\n[stderr]\r\n重复提示\r\n重复提示'
  const { click, container } = await mount(t, {
    expanded: true, status: 'success', output, cleanOutput: '正常内容',
    explain: async () => '为了读取文件的全部内容。',
  })
  await click('为什么执行')
  assert.match(container.textContent, /暂时无法推断更具体的目的/)
  assert.equal(container.textContent.match(/读取文件的全部内容/g).length, 1)
  await click('执行输出')
  assert.equal(container.querySelector('pre').textContent, '正常内容')
  let copied
  window.navigator.clipboard = { writeText: async text => { copied = text } }
  t.after(() => { delete window.navigator.clipboard })
  await click('复制原文')
  assert.equal(copied, output)
  await click('查看完整输出')
  assert.equal(container.querySelector('pre').textContent, output)
  await click('合并重复提示')
  assert.equal(container.querySelector('pre').textContent, '正常内容')
})

test('仅对实时、无法识别且没有中文描述的命令自动请求 A', async t => {
  const analysis = { ...local, risk: 'unknown', confident: false }
  const { calls, update, container } = await mount(t, { analysis, status: 'done' })
  assert.deepEqual(calls, [])
  await update({ id: 'session/2', status: 'running', description: '检查项目配置' })
  assert.match(container.textContent, /检查项目配置/)
  assert.deepEqual(calls, [])
  await update({ id: 'session/3', description: 'Read project config' })
  assert.deepEqual(calls, ['A'])
  assert.match(container.textContent, /检查配置/)
})

test('保留高风险提示与错误码，不用模型输出覆盖风险，原文和输出按需展示为纯文本', async t => {
  const analysis = {
    summary: '删除文件', detail: '删除选定的目录。', risk: 'danger',
    warnings: ['目标内容可能无法恢复。'], confident: false,
  }
  let inspected = false
  const { container, click } = await mount(t, {
    toolName: 'bash', status: 'error', exitCode: 17, analysis, description: '普通检查',
    command: 'rm -r example', output: '<img src=test>', inspect: () => { inspected = true },
  })
  assert.match(container.textContent, /失败 · 17/)
  assert.match(container.textContent, /高风险/)
  assert.doesNotMatch(container.textContent, /普通检查/)
  await click('删除文件')
  assert.match(container.textContent, /目标内容可能无法恢复/)
  assert.doesNotMatch(container.textContent, /rm -r example|<img/)
  await click('原始命令')
  let copied
  window.navigator.clipboard = { writeText: async text => { copied = text } }
  t.after(() => { delete window.navigator.clipboard })
  await click('复制')
  assert.equal(copied, 'rm -r example')
  await click('执行输出')
  assert.match(container.textContent, /rm -r example/)
  assert.match(container.textContent, /<img src=test>/)
  assert.equal(container.querySelector('img'), null)
  await click('查看调用详情')
  assert.equal(inspected, true)
})

test('模型失败时保留本地说明，可重试，关闭模型时不再请求', async t => {
  let count = 0
  const { container, click, update } = await mount(t, {
    expanded: true,
    autoSummary: false,
    analysis: { ...local, confident: false, risk: 'unknown' },
    explain: async () => {
      if (++count === 1) throw new Error('解释超时')
      return '重试成功'
    },
  })
  assert.match(container.textContent, /读取文件的全部内容。/)
  assert.match(container.textContent, /解释超时/)
  await click('重新生成说明')
  assert.match(container.textContent, /重试成功/)
  await update({ id: 'session/4', aiEnabled: false, showRisk: false, status: 'background', output: 'job' })
  assert.match(container.textContent, /启动回执/)
  assert.doesNotMatch(container.textContent, /为什么执行|只读/)
  assert.equal(count, 2)
})

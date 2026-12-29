import { analyzeShell, redact } from './shell.js'

// 同一份工具清单供客户端注册和 Host 校验。新增工具须显式选择可用于解释的字段。
const adapters = new Map()

export function registerTool(name, adapter) {
  if (!name || adapters.has(name) || typeof adapter.read !== 'function' || typeof adapter.analyze !== 'function') {
    throw new Error('工具名重复或缺少 read / analyze 方法')
  }
  adapters.set(name, adapter)
}

export const toolNames = () => [...adapters.keys()]
export const adapterFor = name => adapters.get(name)

function readShell(args) {
  return {
    command: typeof args?.command === 'string' ? args.command : '',
    description: typeof args?.description === 'string' ? args.description : '',
    background: args?.run_in_background === true,
  }
}

for (const name of ['pwsh', 'bash']) {
  registerTool(name, { read: readShell, analyze: command => analyzeShell(name, command) })
}

export function decodeArgs(input) {
  if (typeof input !== 'string') return input ?? {}
  try { return JSON.parse(input) ?? {} } catch { return {} }
}

function execution(block, background) {
  const output = (block.content ?? []).filter(x => x.type === 'text').map(x => x.text).join('\n')
    || block.error?.message || ''
  const exit = /(?:^|\n)\[exit code: (-?\d+|null)\]\s*$/.exec(output)
  const exitCode = exit && exit[1] !== 'null' ? Number(exit[1]) : undefined
  const failed = block.isError || (exit && exitCode !== 0) || /(?:^|\n)\[killed by signal: .+\]\s*$/.test(output)
  let status = 'done'
  if (block.error?.code === 'interrupted' || /\[stopped: [^\]]+\]/.test(output)) status = 'stopped'
  else if (failed) status = 'error'
  else if (background || /\[still running after \d+ms; moved to background job /.test(output)) status = 'background'
  else if (exitCode === 0 || (block.meta?.cwd && block.content?.length === 1 && !/\[.*(?:truncated|spill).*\]$/i.test(output))) status = 'success'
  return { output, exitCode, status }
}

// Harness 的 Windows 运行时在命令前初始化两次编码。仅折叠已知的整对提示，
// 不改动保存或复制的原始输出。失败、主动构造类型、单条提示都按原样显示。
export function separateEncodingNotice(toolName, command, status, output) {
  if (toolName !== 'pwsh' || !output || !['success', 'done'].includes(status)) return null
  if (/::\s*new\b|\bNew-Object\b|Add-Type/i.test(command)) return null
  const notice = 'InvalidOperation: Cannot create type. Only core types are supported in this language mode.'
  const lines = output.split(/\r?\n/)
  const start = lines.lastIndexOf('[stderr]')
  if (start < 0 || lines[start + 1] !== notice || lines[start + 2] !== notice) return null
  if (lines[start + 3] === notice) return null
  const remaining = lines.slice(start + 3)
  const hasError = remaining.some(line => line.trim() && !/^\[exit code: 0\]$/.test(line))
  return [...lines.slice(0, start), ...(hasError ? ['[stderr]'] : []), ...remaining].join('\n')
}

export function viewData(toolName, phase, block) {
  const adapter = adapterFor(toolName)
  const preparing = phase === 'preparing'
  const raw = phase === 'result' ? block.call?.argsRaw : block.argsRaw
  // preparing 的 reader 会记录观察的字段。此时不解析半条命令，也不判断风险。
  const args = preparing ? { description: block.args?.text('description') } : decodeArgs(raw)
  const input = adapter.read(args)
  const state = phase === 'result' ? execution(block, input.background) : { status: preparing ? 'preparing' : 'running' }
  return {
    toolName,
    command: input.command || (!preparing && raw ? raw : ''),
    description: redact(input.description).split(/\r?\n/)[0],
    analysis: adapter.analyze(input.command),
    ...state,
    cleanOutput: separateEncodingNotice(toolName, input.command, state.status, state.output),
  }
}

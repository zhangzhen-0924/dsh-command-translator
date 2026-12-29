// 浏览器和 Host 共享的静态提示。只检查文本，绝不运行命令或读取环境变量。
const MASK = '[已隐藏]';
const assignment = /(?<![\w.-])((?:\$?env:[\w.-]+|[\w.-]{0,96}(?:password|passwd|pwd|token|secret|private[-_]?key|api[-_]?key|access[-_]?key|auth|credential|cookie|signature|session[-_]?id|connection[-_]?string|sas[-_]?key|passphrase)[\w.-]{0,96}|pass|sig)["']?\s*[=:]\s*)("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s;&|,}]+)/gi;

/** 在发送请求及渲染摘要前均调用。无法保证识别任意格式的私密内容。 */
export function redact(text) {
  return String(text ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g, MASK)
    .replace(/(\b[a-z][\w+.-]{0,25}:\/\/)[^\s/?#@]+@/gi, '$1' + MASK + '@')
    .replace(/(\b(?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*:\s*)[^\r\n"']+/gi, '$1' + MASK)
    .replace(/(\b(?:bearer|basic)\s+)[\w.+~\/-]+=*/gi, '$1' + MASK)
    .replace(/(\$_\.[\w.]{0,96}(?:password|token|secret|api.?key|credential|cookie)[\w.]{0,96}\s+-\w+\s+)("[^"]*"|'[^']*'|[^\s}]+)/gi, '$1' + MASK)
    .replace(/((?:^|[\s=(])(?:--?[\w-]*(?:token|password|passwd|secret|api[-_]?key|credential|passphrase|access[-_]?key)|--?user|-u|ConvertTo-SecureString(?:\s+-String)?)\s+)("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s;&|]+)/gi, '$1' + MASK)
    .replace(assignment, '$1' + MASK)
    .replace(/(\b(?:docker\s+login|mysql|sshpass|net\s+use)\b[^;\r\n|]*?\s-p\s*)("[^"]*"|'[^']*'|[^\s;&|]+)/gi, '$1' + MASK)
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{15,}|github_pat_[\w-]{12,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, MASK);
}

const severity = { read: 0, run: 1, unknown: 2, write: 3, service: 4, danger: 5 };
const warnings = {
  unknown: '部分操作依赖脚本或运行环境，无法静态判断，请核对原始命令。',
  write: '可能新增或改写文件及配置。',
  service: '可能影响运行中的服务或远程资源，请确认目标环境。',
  danger: '可能删除或覆盖数据，请先核对目标和备份。'
};

function action(risk, summary, detail, confident = true) {
  return { risk, summary, detail: detail || summary + '。', confident };
}

// 只忽略已知的输出编码初始化，其后每一个语句仍需独立检查。
const encodingSetup = /^(?:\$OutputEncoding|\[Console\]::OutputEncoding)\s*=\s*(?:\[(?:System\.)?Text\.UTF8Encoding\]::new\(\s*\$false\s*\)|\[(?:System\.)?Text\.Encoding\]::UTF8|\$OutputEncoding)$/i;

function splitScript(script, powershell) {
  const parts = [];
  let start = 0;
  let quote = '';
  let dynamic = false;
  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    if (quote !== "'" && ch === (powershell ? '`' : '\\')) {
      i++;
      continue;
    }
    if (quote !== "'" && (script.startsWith('$(', i) || (!powershell && ch === '`'))) dynamic = true;
    if (quote) {
      if (quote === ch) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === '#' && (!i || /\s/.test(script[i - 1]))) {
      parts.push(script.slice(start, i));
      const end = script.indexOf('\n', i);
      i = end === -1 ? script.length : end;
      start = i + 1;
    } else if (';|\n&'.includes(ch) && !(ch === '&' && script[i - 1] === '>')) {
      parts.push(script.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(script.slice(start));
  return { parts: parts.map(part => part.trim()).filter(Boolean), dynamic: dynamic || !!quote };
}

function gitAction(tokens) {
  const args = tokens.map(token => token.toLowerCase());
  const sub = args[0];
  if (args.some(a => /^--output(?:=|$)/.test(a))) return action('write', '将 Git 输出写入文件');
  if (sub === 'reset' && args.includes('--hard')) return action('danger', '强制重置 Git 工作区', '会丢弃已跟踪文件中尚未提交的更改。');
  if (sub === 'clean' && !args.includes('--dry-run') && !args.includes('-n')) return action('danger', '清理 Git 未跟踪文件');
  if (sub === 'push' && args.some(a => /^(-f|--force.*|--delete|-d)$/.test(a))) return action('danger', '强制更新或删除远程 Git 引用');
  if (sub === 'push') {
    const target = tokens.slice(1).filter(a => a !== '--set-upstream');
    const explicit = target.length === 2 && target.every(a => /^[\w][\w./-]*$/.test(a));
    const label = explicit ? '推送 Git 提交到 ' + target.join('/') : '向远程仓库推送 Git 提交';
    return action('service', label, '将本地引用推送到远程仓库，可能触发自动构建或部署。');
  }
  if (sub === 'diff') return action('read', args.includes('--cached') || args.includes('--staged') ? '查看已暂存的代码差异' : '查看 Git 代码差异');
  const queries = { status: '查看 Git 工作区状态', log: '查看 Git 提交记录', show: '查看 Git 对象和变更', grep: '在仓库中搜索文本', 'rev-parse': '查询 Git 引用或仓库路径' };
  if (Object.hasOwn(queries, sub)) return action('read', queries[sub]);
  if (/^(checkout|switch|clone|commit|merge|rebase|add|pull|fetch|restore|reset|revert|apply)$/.test(sub)) {
    return action('write', '执行 Git ' + sub, '可能修改工作区、暂存区或本地仓库记录。');
  }
  return action('unknown', '执行 Git 命令', null, false);
}

function dockerAction(tokens) {
  // 跳过 docker compose -f file -p project 等子命令前的参数。
  const args = tokens.slice(tokens[0] === 'compose' ? 1 : 0);
  while (args[0]?.startsWith('-')) {
    const option = args.shift();
    if (/^(-f|-p|--file|--project-name|--project-directory|--profile|--env-file)$/.test(option)) args.shift();
  }
  const sub = args[0];
  if (/^(rm|rmi|prune)$/.test(sub) || args.includes('prune') || (sub === 'down' && args.some(a => a === '-v' || a === '--volumes'))) {
    return action('danger', '删除 Docker 资源', '请核对容器、镜像和卷的范围，删除卷可能丢失持久化数据。');
  }
  if (sub === 'ps') return action('read', '查看 Docker 容器状态');
  if (sub === 'inspect' || sub === 'images') return action('read', '查看 Docker 资源信息');
  if (sub === 'logs') return action('read', '查看 Docker 服务日志');
  if (sub === 'build') return action('run', '构建 Docker 镜像', '运行镜像构建步骤，会占用存储空间和计算资源。');
  if (sub === 'up') {
    const target = args.at(-1);
    const suffix = /^[\w][\w.-]*$/.test(target) && target !== 'up' ? ' ' + target : '';
    const build = args.includes('--build') ? '构建并' : '';
    return action('service', build + '启动容器服务' + suffix, 'Docker Compose 将' + build + '启动服务，现有容器可能被替换，服务可能短暂中断。');
  }
  if (sub === 'down') return action('service', '停止并移除 Compose 容器和网络');
  const ops = { start: '启动容器', stop: '停止容器', restart: '重启容器', kill: '终止容器', run: '运行新容器', push: '推送镜像到远程仓库' };
  if (Object.hasOwn(ops, sub)) return action('service', 'Docker ' + ops[sub]);
  return action('unknown', '执行 Docker 命令', null, false);
}

// focus 用于折叠行，extra 补充展开后需要的字段和匹配方式。
function readStep(text, focus = text, extra = '') {
  return { ...action('read', text), focus, extra };
}

function shortPath(path) {
  const file = path?.split(/[\\/]/).at(-1) || '';
  return file.length > 24 ? '…' + file.slice(-23) : file;
}

function psStep(cmd, tokens, args, part, path) {
  const value = flag => args.includes(flag) ? tokens[args.indexOf(flag) + 1] : '';
  const flags = args.filter(arg => arg.startsWith('-'));
  const only = (...allowed) => flags.every(flag => allowed.includes(flag));
  const file = shortPath(value('-literalpath') || value('-path') || path);
  const fields = tokens.filter((token, i) => !token.startsWith('-') && !/^\d+$/.test(token) && args[i - 1] !== '-encoding')
    .join('').replaceAll(',', '、');
  if (cmd === 'import-csv' && file && only('-path', '-literalpath', '-encoding')) {
    return readStep('读取 ' + file, '', '从 ' + file + ' 读取记录');
  }
  if (cmd === 'convertfrom-json' && only('-ashashtable', '-depth', '-noenumerate')) return readStep('解析 JSON', '', '解析 JSON');
  if (cmd === 'convertto-json' && only('-compress', '-depth', '-asarray')) {
    const output = args.includes('-compress') ? '输出紧凑 JSON' : '输出 JSON';
    return readStep(output, '', output);
  }
  if (cmd === 'where-object') {
    // 白名单仅允许 $_.字段与单个普通字面量比较，拒绝方法调用及嵌套语句。
    const comparison = part.match(/^Where-Object\s+\{\s*\$_\.([\w.]+)\s+-(eq|ne|gt|lt|ge|le|match|like)\s+('[^']+'|"[^"]+"|\d+(?:\.\d+)?|\$(?:true|false|null))\s*\}$/i);
    if (!comparison) return null;
    const [, field, operator, literal] = comparison;
    const text = literal.replace(/^['"$]|['"]$/g, '');
    if (!/^[\p{L}\d._ *?|/-]{1,32}$/u.test(text)) return null;
    const op = { eq: '为', ne: '不为', gt: '大于', lt: '小于', ge: '至少为', le: '不超过', match: '匹配', like: '匹配' };
    return readStep('筛选 ' + field + ' ' + op[operator.toLowerCase()] + ' ' + text);
  }
  if (cmd === 'group-object' && fields && only('-property', '-noelement')) return readStep('按 ' + fields + ' 分组');
  if (cmd === 'sort-object' && only('-property', '-descending', '-unique')) {
    const order = args.includes('-descending') ? '降序' : '升序';
    return readStep((fields ? '按 ' + fields + ' ' : '') + order + (args.includes('-unique') ? '并去重' : ''));
  }
  if (/^(select-object|select)$/.test(cmd) && only('-first', '-last', '-property', '-expandproperty')) {
    const count = value('-first') || value('-last');
    if ((flags.includes('-first') || flags.includes('-last')) && !/^\d+$/.test(count)) return null;
    if (flags.includes('-first') && flags.includes('-last')) return null;
    const limit = count ? '取' + (value('-first') ? '前' : '后') + ' ' + count + ' 条' : '';
    const columns = fields ? (value('-expandproperty') ? '展开 ' : '保留 ') + fields : '';
    if (limit || columns) return readStep([limit, columns].filter(Boolean).join('，'), limit, columns);
  }
  if (/^(get-childitem|gci)$/.test(cmd) && only('-path', '-literalpath', '-file', '-filter', '-recurse', '-force')) {
    const glob = value('-filter') || (file === '.' ? '' : file);
    return readStep((args.includes('-recurse') ? '递归' : '') + '列出' + (glob ? ' ' + glob + ' ' : '') + (args.includes('-file') ? '文件' : '目录项'));
  }
  if (cmd === 'get-filehash' && only('-algorithm', '-path', '-literalpath')) {
    const algorithm = (value('-algorithm') || 'SHA256').toUpperCase();
    if (/^(SHA1|SHA256|SHA384|SHA512|MD5)$/.test(algorithm)) return readStep('计算文件的 ' + algorithm + ' 校验值');
  }
  if (/^(select-string|sls)$/.test(cmd) && only('-path', '-literalpath', '-pattern', '-simplematch', '-casesensitive', '-allmatches')) {
    const pattern = value('-pattern') || (flags.length === 0 && tokens[0]);
    const source = shortPath(value('-path') || value('-literalpath'));
    if (pattern) {
      const search = (source ? '在 ' + source + ' 中' : '') + '查找“' + pattern.slice(0, 24) + '”';
      const mode = args.includes('-simplematch') ? '按字面文本' : '按正则表达式';
      const casing = args.includes('-casesensitive') ? '区分大小写' : '忽略大小写';
      return readStep(search, search, mode + '匹配，' + casing);
    }
  }
  if (cmd === 'measure-object' && only('-property', '-sum', '-average', '-maximum', '-minimum', '-line')) {
    const units = { '-sum': '总和', '-average': '平均值', '-maximum': '最大值', '-minimum': '最小值', '-line': '行数' };
    return readStep('统计' + (fields ? ' ' + fields + ' ' : '') + (flags.map(f => units[f]).filter(Boolean).join('、') || '条数'));
  }
  return null;
}

function bashStep(cmd, tokens) {
  const flags = tokens.filter(t => t.startsWith('-'));
  const values = tokens.filter(t => !t.startsWith('-'));
  if (/^(grep|rg)$/.test(cmd) && flags.every(f => /^-[iEnFhHoirv]+$/.test(f)) && values.length) {
    const source = shortPath(values[1]);
    const label = flags.some(f => f.includes('v')) ? '排除' : '筛选';
    return readStep((source ? '在 ' + source + ' 中' : '') + label + '匹配“' + values[0].slice(0, 24) + '”的' + (flags.some(f => f.includes('o')) ? '文本' : '行'));
  }
  if (cmd === 'sort') {
    if (flags.some(f => /^-[a-z]*o|^--output(?:=|$)/i.test(f))) return action('write', '将排序结果写入文件');
    if (!flags.every(f => /^-[rnu]+$/.test(f))) return null;
    const options = flags.join('');
    const sort = (options.includes('n') ? '按数值' : '') + (options.includes('r') ? '降序' : '升序') + '排列';
    const text = sort + (options.includes('u') ? '并去重' : '');
    return readStep(text, options ? text : '');
  }
  if (cmd === 'uniq' && flags.every(f => f === '-c')) {
    if (values.length > 1) return action('write', '将去重结果写入文件');
    return flags.length ? readStep('统计连续重复行数', '统计重复次数') : readStep('合并相邻重复行');
  }
  if (cmd === 'wc' && tokens[0] === '-l') return readStep('统计' + (values.length ? ' ' + shortPath(values[0]) + ' ' : '') + '行数');
  if (/^(head|tail)$/.test(cmd) && (!tokens.length || /^(-n ?|--lines=|-)\d+$/.test(tokens.join(' ')))) {
    const count = tokens.length ? tokens.at(-1).match(/\d+$/)[0] : '10';
    return readStep('取' + (cmd === 'head' ? '前' : '后') + ' ' + count + ' 行');
  }
  return null;
}

function classify(part, pathHint, powershell) {
  const words = part.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
  const tokens = words.map(word => word.replace(/^(['"])(.*)\1$/, '$2'));
  const cmd = tokens.shift()?.split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/, '');
  const args = tokens.map(token => token.toLowerCase());
  const offset = /^(head|tail)$/.test(cmd) && /^(?:-n|-c|--lines|--bytes)$/.test(args[0]) ? 2 : 0;
  const index = tokens.findIndex((token, i) => i >= offset && !token.startsWith('-'));
  let path = tokens[index];
  if (path?.startsWith('$')) {
    path = pathHint && words[index + 1].toLowerCase() === pathHint[1].toLowerCase() ? pathHint[2] : '';
  }
  const target = path ? ' ' + path.slice(0, 180) : '';
  const unknown = () => action('unknown', '操作有待核对', null, false);
  const psPipeline = /^(import-csv|convertfrom-json|convertto-json|where-object|group-object|sort-object|select-object|select|get-childitem|gci|get-filehash|select-string|sls|measure-object)$/;
  if (powershell && psPipeline.test(cmd)) {
    if (cmd !== 'where-object' && /[{}()$]/.test(part)) return unknown();
    return psStep(cmd, tokens, args, part, path) || unknown();
  }
  if (!powershell && /^(grep|rg|sort|uniq|wc|head|tail)$/.test(cmd)) {
    const result = bashStep(cmd, tokens);
    if (result) return result;
    if (!/^(head|tail)$/.test(cmd)) return unknown();
  }
  if (cmd === 'git') {
    return gitAction(tokens[0] === '-C' ? tokens.slice(2) : tokens);
  }
  if (cmd === 'docker' || cmd === 'docker-compose') return dockerAction(cmd === 'docker' ? tokens : ['compose', ...tokens]);
  if (/^(rm|rmdir|rd|del|erase|remove-item|ri|unlink|format|mkfs|truncate|shred|clear-content)$/.test(cmd) || (cmd === 'find' && args.includes('-delete'))) {
    return action('danger', '删除或清空' + (target || '文件或目录'), '目标内容可能无法恢复，请检查通配符和递归范围。');
  }
  if (/^(get-content|gc|cat|type|more|less|head|tail)$/.test(cmd)) return action('read', '读取文件' + target, '读取' + (target || '指定文件') + ' 的内容并输出。');
  if (/^(ls|dir|gci|get-childitem|test-path|get-item|stat|pwd|get-location|resolve-path)$/.test(cmd)) return action('read', '查看文件或目录' + target);
  if (/^(rg|grep|select-string|sls|findstr)$/.test(cmd)) return action('read', '搜索匹配的文本');
  if (/^(ps|tasklist|get-process|get-service)$/.test(cmd)) return action('read', '查看进程或服务状态');
  if (cmd === 'free') return action('read', '查看内存和交换空间占用');
  if (/^(df|du)$/.test(cmd)) return action('read', '查看磁盘空间使用情况');
  if (/^(top|uptime|uname|whoami|get-computerinfo)$/.test(cmd)) return action('read', '查询系统信息和资源使用情况');
  if (/^(cd|set-location|pushd|popd)$/.test(cmd)) return action('read', '切换工作目录' + target);
  if (cmd === 'sort' && args.some(a => /^(-o|--output(?:=|$))/.test(a))) return action('write', '将排序结果写入文件');
  if (/^(select-object|select|sort-object|sort|measure-object|format-table|out-string|wc|cut|echo|write-output|write-host|printf)$/.test(cmd)) {
    return action('read', '整理或输出文本');
  }
  if (/^(mv|cp|touch|mkdir|md|new-item|move-item|copy-item|rename-item|set-content|add-content|out-file|tee|tee-object|chmod|chown)$/.test(cmd)) {
    return action('write', '写入或更改文件' + target);
  }
  if (/^(start-service|stop-service|restart-service|restart-computer|reboot|shutdown|kill|stop-process)$/.test(cmd)) return action('service', '更改进程或服务状态' + target);
  if (cmd === 'systemctl') {
    if (/^(status|list-units|is-active)$/.test(args[0])) return action('read', '查看系统服务状态');
    return action('service', '管理系统服务');
  }
  if (/^(pytest|py\.test)$/.test(cmd) || (/^(python[\d.]*|py)$/.test(cmd) && args[0] === '-m' && /^(pytest|unittest)$/.test(args[1]))) {
    return action('run', '运行 Python 自动化测试', '测试代码可能读写临时文件或访问外部服务。');
  }
  if (/^(npm|pnpm|yarn|node|npx|pip[\d.]*)$/.test(cmd)) {
    if (/^(install|i|add|update|uninstall)$/.test(args[0])) return action('write', '更新项目依赖');
    if (args.includes('test') || args.includes('--test')) return action('run', '运行项目自动化测试');
    if (args.includes('build')) return action('run', '构建项目');
  }
  if (/^(curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|scp|ssh)$/.test(cmd)) return action('unknown', '访问网络或远程主机', '请求可能发送数据或改变远程状态。', false);
  if (/^(pwsh|powershell|bash|sh|zsh|cmd|python[\d.]*|py|node|iex|invoke-expression)$/.test(cmd)) return action('unknown', '执行脚本或嵌套命令', null, false);
  return action('unknown', '执行未识别的命令', null, false);
}

export function analyzeShell(toolName, command) {
  const powershell = /pwsh|powershell/i.test(toolName);
  const script = String(command ?? '');
  const actions = [];
  // 超长的内联脚本不逐条渲染，随后仍对完整文本检查危险操作。
  const { parts, dynamic } = script.length > 64000
    ? { parts: [], dynamic: true }
    : splitScript(script, powershell);
  let pathHint;
  for (const part of parts) {
    if (powershell && encodingSetup.test(part)) continue;
    const clean = redact(part).replace(/^(?:sudo\s+|command\s+|env\s+)+/i, '');
    // 仅记录上一条赋值中明确的单引号文件路径，不替换脚本，不求值。
    const previousPath = pathHint;
    pathHint = powershell && clean.match(/^(\$\w+)\s*=\s*'((?:[A-Za-z]:)?[\p{L}\d._ \\/-]*[\\/][\p{L}\d._ -]+)'$/u);
    if (pathHint) continue;
    if (/^(?:\$?\w+)=("[^"$]*"|'[^']*'|[\w./-]+)$/.test(clean)) continue;
    const result = classify(clean, previousPath, powershell);
    actions.push(result);
    if (result.risk === 'read' && !/^where-object\s/i.test(clean)) {
      const code = clean.replace(/'[^']*'/g, '');
      const nested = /[{}()]/.test(code.replace(/"[^"]*"/g, ''));
      const variable = code.match(/\$[\w:{]+/g)?.some(name => name.toLowerCase() !== previousPath?.[1]?.toLowerCase());
      if (nested || variable) actions.push(action('unknown', '检查动态表达式', null, false));
    }
    if (/(^|[^>])>{1,2}\s*(?![&>])\S/.test(clean) && !/>\s*(?:\$null|\/dev\/null)\s*$/i.test(clean)) {
      actions.push(action('write', '重定向输出到文件'));
    }
  }
  if (dynamic || actions.length === 0) actions.push(action('unknown', '脚本操作有待确认', null, false));
  const confident = actions.every(a => a.confident);
  // 脚本、嵌套 shell 或变量展开可能挡住真正的可执行名，宁可多提示一次。
  if (!confident && /(?:^|[\s;&|("'{}])(?:rm|remove-item|del|rmdir|shred|mkfs|git\s+reset\s+--hard|drop\s+(?:database|table))\b/i.test(command)) {
    actions.push(action('danger', '脚本中可能包含删除或重置操作', null, false));
  } else if (!confident && /\b(set-content|add-content|out-file|tee-object|copy-item|move-item)\b/i.test(command)) {
    actions.push(action('write', '脚本中可能包含写入操作', null, false));
  }
  if (actions.length > 1 && actions.every(a => a.risk === 'read') && actions.some(a => a.focus !== undefined)) {
    const focus = actions.map(a => a.focus ?? a.summary).filter(Boolean).join('，');
    const steps = actions.map(a => a.summary).join('，');
    const summary = focus || steps;
    const brief = summary.length > 54 ? summary.slice(0, 24) + '…' + summary.slice(-26) : summary;
    // 折叠行展开后依然可见，正文只补充来源、输出字段和匹配方式。
    const extras = actions.map(a => a.extra).filter(Boolean);
    const body = extras.length && summary.length <= 54 ? extras.join('，') : steps;
    const detail = body.length > 84 ? body.slice(0, 40) + '…' + body.slice(-40) : body;
    return { ...action('read', brief, detail + '。'), warnings: [] };
  }
  const primary = actions.reduce((best, next) => severity[next.risk] > severity[best.risk] ? next : best);
  const ordered = [primary, ...actions];
  const notes = new Set(ordered.map(a => warnings[a.risk]).filter(Boolean));
  const summary = primary.summary.replace(/\s+/g, ' ').trim();
  const details = [...new Set(ordered.map(a => a.detail))];
  return {
    summary: summary.length > 54 ? summary.slice(0, 53) + '…' : summary,
    detail: details.slice(0, 5).join(''),
    risk: primary.risk,
    warnings: [...notes],
    confident
  };
}

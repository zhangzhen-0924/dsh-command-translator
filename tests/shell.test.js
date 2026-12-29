import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeShell, redact } from '../src/shell.js';

const pwsh = command => analyzeShell('pwsh', command);
const bash = command => analyzeShell('bash', command);
const setup = '$OutputEncoding=[System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=$OutputEncoding;';

test('PowerShell 输出编码前缀不干扰真实目标和状态', () => {
  const result = pwsh(setup + " Get-Content -Raw -LiteralPath '文档/版本 1;2.txt' | Select-Object -First 5");
  assert.equal(result.summary, '读取文件 文档/版本 1;2.txt，取前 5 条');
  assert.equal(result.risk, 'read');
  assert.ok(result.confident);
  assert.doesNotMatch(result.detail, /UTF8Encoding/);
  const script = pwsh("[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);$k='src/x.py';Get-Content $k");
  assert.equal(script.risk, 'read');
  assert.equal(script.summary, '读取文件 src/x.py');
  assert.equal(pwsh("$k = 'C:\\资料\\版本 1.py'; Get-Content -Raw $K").summary, '读取文件 C:\\资料\\版本 1.py');
});

test('筛选 CSV 后按字段排序并提取指定列，不推测数值类型', () => {
  const row = pwsh(setup + "Import-Csv -LiteralPath .\\checks.csv | Where-Object { $_.Status -eq 'failed' } | Sort-Object -Property Ms -Descending | Select-Object -First 2 Name,Ms");
  assert.equal(row.confident, true);
  assert.equal(row.risk, 'read');
  assert.match(row.summary, /Status.*failed.*Ms.*降序.*前 2 条/);
  assert.match(row.detail, /checks\.csv.*Name、Ms/);
  assert.doesNotMatch(row.detail, /数值|最慢/);
  assert.ok(row.detail.length < 75);
  const more = pwsh('Import-Csv jobs.csv | Where-Object { $_.State -eq "ok" } | Sort-Object Ms | Select-Object -First 7 Name, Ms | ConvertTo-Json -Compress');
  assert.equal(more.confident, true);
  assert.match(more.summary, /State.*ok.*升序.*前 7 条/);
  assert.match(more.detail, /jobs\.csv.*Name、Ms.*紧凑 JSON/);
  assert.doesNotMatch(more.detail, /State.*升序/);
});

test('日志搜索统计、文件排序和完整性检查保留具体操作', () => {
  const log = pwsh("Get-Content -LiteralPath .\\events.log | Select-String -Pattern 'ERROR' | Measure-Object -Line");
  assert.equal(log.risk, 'read');
  assert.ok(log.confident);
  assert.match(log.summary, /events\.log.*ERROR.*行数/);
  assert.match(log.detail, /正则表达式.*忽略大小写/);
  assert.doesNotMatch(log.detail, /events\.log/);
  const exact = pwsh("Get-Content other.log | Select-String -Pattern 'ID' -SimpleMatch -CaseSensitive | Measure-Object -Line");
  assert.match(exact.detail, /字面文本.*区分大小写/);
  const files = pwsh("Get-ChildItem -LiteralPath . -File -Filter '*.csv' | Sort-Object Length -Descending | Select-Object Name,Length");
  assert.ok(files.confident);
  assert.match(files.summary, /\*\.csv.*Length.*降序/);
  assert.match(files.detail, /Name、Length/);
  const integrity = pwsh("Get-ChildItem -File -Filter '*.txt' | Get-FileHash -Algorithm SHA256 | Select-Object Path,Hash");
  assert.ok(integrity.confident);
  assert.match(integrity.summary, /\*\.txt.*SHA256/);
  assert.match(integrity.detail, /Path、Hash/);
});

test('JSON 分组与 Bash 逐行统计展示完整流程', () => {
  const json = pwsh('Get-Content -Raw .\\steps.json | ConvertFrom-Json | Group-Object Status | Sort-Object Count -Descending | Select-Object Name,Count | ConvertTo-Json -Compress');
  assert.ok(json.confident);
  assert.match(json.summary, /steps\.json.*Status 分组.*Count 降序/);
  assert.match(json.detail, /解析 JSON.*Name、Count.*紧凑 JSON/);
  assert.ok(json.detail.length <= 40);
  const counts = bash("grep -Ei 'ERROR|WARN' app.log | sort | uniq -c | sort -nr | head -n 5");
  assert.ok(counts.confident);
  assert.match(counts.summary, /ERROR.*重复.*降序.*前 5 行/);
  assert.match(counts.detail, /app\.log.*统计.*重复.*数值.*前 5 行/);
  assert.match(bash("grep 'warn' app.log | wc -l").summary, /warn.*行数/);
});

test('未知字段表达式和嵌套操作不应被判定为只读管道', () => {
  for (const script of [
    "Import-Csv data.csv | Where-Object { $_.Status -eq $env:TARGET }",
    "Get-Content x | Select-Object @{Name='a';Expression={$_.ToString()}}",
    "Get-Content (Get-Item x) | Measure-Object",
    "Import-Csv file.csv | Where-Object { Test-Path $_.Name }",
    "Get-ChildItem | Sort-Object { $_.Name.ToUpper() }",
    "Get-Content x | ConvertFrom-Json | UnknownTool"
  ]) {
    assert.equal(pwsh(script).confident, false, script);
    assert.equal(pwsh(script).risk, 'unknown', script);
  }
  assert.equal(pwsh('Get-ChildItem | Where-Object { Remove-Item $_ }').risk, 'danger');
  assert.equal(pwsh("Import-Csv input.csv | Where-Object { Set-Content out test }").risk, 'write');
  assert.equal(pwsh("Get-ChildItem -File | Get-FileHash | Out-File hashes.txt").risk, 'write');
  assert.equal(bash('grep error app.log | sort -o report.txt').risk, 'write');
  assert.equal(bash('grep error app.log | uniq input output').risk, 'write');
  assert.equal(bash('grep error app.log | sort | rm -f output').risk, 'danger');
  assert.equal(bash('grep "$pattern" app.log | sort | head').risk, 'unknown');
  assert.equal(pwsh('Get-Content $env:LOG | Select-String -Pattern "ERROR" | Measure-Object').risk, 'unknown');
  assert.equal(pwsh("Import-Csv events.csv | Select-Object -First").risk, 'unknown');
});

test('路径提示不展开环境、动态赋值或敏感值', () => {
  for (const script of [
    '$k="src/hidden.py"; Get-Content $k',
    "$password='src/hidden.py'; Get-Content $password",
    "$k='src/hidden.py'; Get-Content $env:k",
    "$k='src/hidden.py'; $k='other/new.py'; Get-Content $k",
    "$k='src/hidden.py'; Get-Content '$k'",
    "$k='src/sk-hidden0123456789.py'; Get-Content $k"
  ]) assert.doesNotMatch(JSON.stringify(pwsh(script)), /hidden/);
});

test('注释和引号内的分号不触发删除告警', () => {
  assert.equal(bash("printf '%s' 'abc; rm -rf /' # rm -rf /tmp/test").risk, 'read');
  assert.equal(pwsh("Get-Content 'file #1.txt'").risk, 'read');
  assert.equal(bash('echo "one|two" # comment\ngit status').risk, 'read');
});

test('组合和嵌套命令不会掩盖删除', () => {
  for (const command of [
    'git status && sudo rm -rf /tmp/old',
    'cd /tmp; printf x | xargs rm -f',
    'cat "$(rm -rf /tmp/old)"',
    'bash -c "rm -fr ./out"',
    'git reset --hard HEAD',
    'docker compose down -v',
    'docker volume prune',
    'find . -name "*.tmp" -delete'
  ]) {
    assert.equal(bash(command).risk, 'danger', command);
    assert.ok(bash(command).warnings.length);
  }
  const result = pwsh(setup + 'Get-Process; Remove-Item -LiteralPath C:\\data -Recurse -Force; Get-ChildItem');
  assert.equal(result.risk, 'danger');
  assert.match(result.summary, /删除/);
});

test('区分查询、运行、写入与服务操作', () => {
  assert.equal(bash('git -C repo status --porcelain').risk, 'read');
  assert.match(bash('git diff --cached').summary, /已暂存/);
  assert.equal(bash('git push origin main').risk, 'service');
  assert.match(bash('git push origin master3.0').summary, /origin\/master3\.0/);
  assert.match(bash('git -C repo push --set-upstream origin Feature-X').summary, /origin\/Feature-X/);
  assert.equal(bash('head -n 5 src/file.ts').summary, '读取文件 src/file.ts');
  assert.equal(bash('tail --lines 7 file.txt').summary, '读取文件 file.txt');
  assert.equal(bash('sort -o file.txt source').risk, 'write');
  assert.equal(bash('cat source | sort --output=file.txt').risk, 'write');
  assert.equal(bash('sort file.txt').risk, 'read');
  assert.equal(bash('ls | grep txt > files.txt').risk, 'write');
  assert.equal(pwsh('Get-Content a | Set-Content b').risk, 'write');
  assert.equal(bash('python3 -m pytest tests/').risk, 'run');
  assert.equal(pwsh('& "C:\\Tools\\python.exe" -m pytest').risk, 'run');
  assert.equal(bash('docker compose build qa').risk, 'run');
  assert.equal(bash('docker compose -f docker-compose.yml -p demo down --volumes').risk, 'danger');
  assert.match(bash('docker-compose restart api').summary, /重启容器/);
  assert.equal(bash('git diff --output=t.patch').risk, 'write');
  const service = bash('docker compose up -d --build qa-service');
  assert.equal(service.risk, 'service');
  assert.match(service.summary, /构建并启动.*qa-service/);
  assert.match(service.detail, /容器可能被替换/);
  const combined = bash('git status; docker compose up -d --build');
  assert.equal(combined.risk, 'service');
  assert.equal(combined.summary, '构建并启动容器服务');
  assert.match(combined.detail, /Git 工作区状态/);
});

test('未知命令和动态行为保守标记', () => {
  for (const item of [bash(''), bash('node some-script.js'), pwsh('Invoke-Expression $x'), bash('echo $(get_value)'), bash('foo | cat'), bash('cat "unfinished')]) {
    assert.equal(item.risk, 'unknown');
    assert.equal(item.confident, false);
    assert.ok(item.warnings.length);
  }
});

test('超长内联脚本仍会检查明显的删除动作', () => {
  const script = 'echo ' + 'x'.repeat(66000);
  assert.equal(bash(script).risk, 'unknown');
  assert.equal(bash(script + ';rm -rf /tmp/old').risk, 'danger');
});

test('模型输入和本地解释不回显常见凭证', () => {
  for (const input of [
    'export OPENAI_API_KEY=VERYSECRET',
    'curl https://user:VERYSECRET@example.com/data?token=VERYSECRET&limit=5',
    'curl https://example.com/?api_key=VERYSECRET',
    'curl -u user:VERYSECRET https://example.com',
    'curl -H "Authorization: Bearer VERYSECRET" -H "Cookie: secret=VERYSECRET; path=/"',
    'curl -H "X-API-Key: VERYSECRET" -d \'{"password":"VERYSECRET"}\'',
    'docker login -u test -p VERYSECRET',
    'echo --token "word VERYSECRET" --password=VERYSECRET',
    '$env:EXAMPLE="word VERYSECRET"; Get-Content data',
    "$pwd = ConvertTo-SecureString 'word VERYSECRET' -AsPlainText -Force",
    "$password = 'word VERYSECRET'; Get-Process",
    '$headers = @{Authorization = "Bearer VERYSECRET"}',
    "Import-Csv users.csv | Where-Object { $_.Password -eq 'VERYSECRET' }",
    'cat https://example.test/a?token=VERYSECRET',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nVERYSECRET\n-----END OPENSSH PRIVATE KEY-----'
  ]) {
    assert.doesNotMatch(redact(input), /VERYSECRET/, input);
    assert.doesNotMatch(JSON.stringify(pwsh(input)), /VERYSECRET/, input);
  }
  assert.equal(redact('git diff --cached'), 'git diff --cached');
  assert.doesNotMatch(redact('sk-abcdefghijklmnops'), /abcdefghijklmnops/);
});

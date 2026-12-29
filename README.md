# 指令翻译官 · DSH Command Translator

在 DeepSeek Harness 的会话里，用简体中文说明智能体正在执行的 PowerShell 和 Bash 命令。折叠时看摘要和风险，展开时看操作细节，想知道用途时再点「为什么执行这条命令？」。

[下载安装包](https://github.com/zhangzhen-0924/dsh-command-translator/releases/latest/download/dsh-command-translator.tgz) · [发布记录](https://github.com/zhangzhen-0924/dsh-command-translator/releases) · [English](#english) · [MIT](LICENSE)

社区插件，适配 **DeepSeek Harness 0.3.0-rc.4**。覆盖 `pwsh` 和 `bash` 工具卡片，包括程序调用下的同名子调用。其他工具仍使用 Harness 原来的视图。

![PowerShell 读取示例文件的命令卡片，包含只读标签、模型解释和原始命令入口](https://raw.githubusercontent.com/zhangzhen-0924/dsh-command-translator/main/assets/command-card.png)

## 实际示例

```powershell
Get-Content -LiteralPath .\events.log | Select-String -Pattern 'ERROR' | Measure-Object -Line
```

| 查看方式 | 卡片内容 |
| --- | --- |
| 折叠 | 读取文件 .\events.log，查找“ERROR”，统计行数　·　只读 |
| 展开 | 按正则表达式匹配，忽略大小写。 |
| 按需分析目的 | 评估错误日志规模。 |

以上示例来自测试目录。执行目的由模型根据任务上下文推测，实际回答可能不同。

## 桌面安装

1. 从 [GitHub Releases](https://github.com/zhangzhen-0924/dsh-command-translator/releases) 下载 `dsh-command-translator.tgz`，保存到长期保留的本地文件夹。GitHub 自动生成的源码压缩包需要自行构建。
2. 在桌面客户端打开「插件 → 添加插件 → 安装第三方插件」，粘贴安装包的本机绝对路径，点击「安装」。请保留安装包，避免本地依赖路径失效。
3. 在「已安装插件」中打开 `dsh-command-translator`，确认组件显示「运行中」。如果客户端提示重启，请退出并重新打开。
4. 希望每次都能看到中文摘要时，打开「设置 → 会话偏好 → 工作步骤展示」，选择「完全展开」。在标准模式下，展开本轮的耗时行和「执行了命令」分组即可。

桌面版与全局 npm CLI 分开管理。停用或卸载可在桌面插件页完成。插件不会改写原始命令、审批流程或对话消息。

## 怎么用

- **折叠时看摘要**。准备阶段优先显示已有中文描述。派发后本地解析整条命令，包括常见的编码前缀、管道、Git 和 Docker 操作。无法识别且缺少中文描述的运行中命令可自动请求模型。已结束的历史命令不会自动批量补发请求。
- **展开看操作**。已识别的只读管道立即展示筛选、排序、数量和字段等信息。点「模型补充」可换成一句模型说明。其他命令展开后自动请求补充，失败时保留本地说明，可重试。
- **点「为什么执行这条命令？」**。仅此时附上命令前最近一条直接用户消息的文本，最多 2,000 个字符。模型用一句话推测用途。没有任务文字时跳过请求。
- **核对输出**。原始命令和输出可单独展开、复制。若 PowerShell 的标准错误流开头出现两条相同的已知编码初始化提示，卡片合并显示并保留其他错误。失败时不合并。「查看完整输出」和「复制原文」均保留全部原文。
- **风险提示**。按只读、执行、修改、服务变更、高风险、待核对分类。风险来自本地静态规则，模型无法把删除等风险改成只读。标签不表示执行结果。动态变量、别名、外部脚本、远程环境及复杂的嵌套语法都可能导致误判。重要操作请核对原文。
- **试用**。让智能体用 PowerShell 执行 `Get-Content -Raw README.md` 或用 Bash 执行 `git status`。卡片应显示中文摘要与只读标签。使用文件读取工具而非 shell 时，沿用原有文件卡片。

## 模型与隐私

在插件详情页设置。默认开启风险提示、模型补充和自动翻译。摘要与详细解释、执行目的分析可分别跟随当前会话或指定已配置的模型。跟随会话读取当前已记录的主请求模型，切换模型后通常在新请求生效。模型列表取自 Harness，不需要给插件填写密钥。

模型请求独立消耗额度。操作说明只发送工具名和命令。自动摘要和目的分析还附带简短描述，目的分析另含上述任务文字。插件会尽量遮盖常见密钥、密码、授权头和连接串，不发送命令输出。脱敏可能遗漏任意格式的机密、代码或路径。**敏感项目可先关闭「使用模型补充解释」**，仅保留静态分析。展开的原文和复制内容保持原样。

超出 12,000 个字符的命令跳过模型。请求并发上限为 2，连同排队最多 16 项，含排队的摘要和操作说明最长等待 20 秒，按需生成的执行目的最长等待 30 秒。成功解释按会话、档位、模型及脱敏后的输入保存在内存中，最多 128 条。插件不会把生成内容追加到主对话。偏好保存在当前客户端的本地存储。

## 开发与扩展

使用 Node.js 24 和 npm，在项目根目录运行以下命令。

```sh
npm ci
npm test
npm pack
```

测试自动构建两个插件入口及远程方法描述。测试使用本地模拟适配器，无需真实密钥。构建包只含运行文件、安装声明、说明文档与许可声明。

- `src/tools.js` 是前后端共享注册表。使用 `registerTool(name, { read, analyze })` 接入一个新工具。只挑选可用于解释的字段，分别实现参数提取和风险分析。新工具的动作和状态语义不同于 shell 时，应同时补充专用视图和测试。
- `src/shell.js` 解析 PowerShell、Bash 和常见工具，处理脱敏。不会执行待解释的指令。
- `src/client.jsx` 注册命令视图和设置页。`src/card.jsx` 与 `src/preferences.jsx` 管理交互。
- `src/remote.js` 声明 Host 与客户端共享的请求结构。`src/host.js` 在会话访问控制下调用模型。`src/history.js` 按会话和调用编号取回原始命令，归档记录使用只读句柄。
- `src/model.js` 负责独立请求、超时、取消、缓存和限流。只接受模型返回的纯文本，不调用工具。

升级 Harness 时请先核对工具视图优先级、会话记录和模型接口，再更新 `engines.dsh` 并在独立配置中验证。

## English

This community plugin adds Simplified Chinese summaries and risk labels to PowerShell and Bash calls in DeepSeek Harness 0.3.0-rc.4. Expand a card for operation details and the original command or output. Select the purpose button to ask the configured model why the command might be useful. Risk labels are static hints and may miss side effects.

Download `dsh-command-translator.tgz` from [Releases](https://github.com/zhangzhen-0924/dsh-command-translator/releases). In the desktop app, open **Plugins → Add plugin**, select third-party installation, enter the absolute path to the file and enable the plugin. Keep the archive in place.

Model assistance is enabled by default and can incur charges. The selected provider receives the command after best-effort redaction. Summary and purpose requests can include a short description. Purpose requests also include up to 2,000 characters of the preceding user message. The plugin excludes tool output from these requests. Disable model assistance in the plugin settings before working with sensitive data.

For development, use Node.js 24 and run `npm ci`, `npm test` and `npm pack`. Tests use simulated model responses. The release archive includes third-party notices in `lib/THIRD-PARTY.txt`.

## 许可

本项目采用 [MIT 许可证](LICENSE)。预构建包中的第三方许可声明见 `lib/THIRD-PARTY.txt`。

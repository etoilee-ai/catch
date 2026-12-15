"""Agent files that show the design sample (docs/design/v1) on the real engine.

Each record is a copy of a record Claude Code or Codex really wrote, taken from the recorded
fixtures named in TEMPLATES, with only its content, ids, paths and times replaced by the design
sample's. Edit CONVERSATIONS below for first and later prompts, titles, last replies, turn counts,
files and times; SPANS for activity spans; and the content constants for artifact texts. The turns follow
docs/design/v1/source/Conversations.dc.html. Times count back from the design's moment, which the
dev server's `--now` makes the engine's clock. The home is /Users/me, as in the sample; the
fixture manifest maps it to the server's own home. Run with any Python 3; it rewrites `home/`.
"""

import copy
import difflib
import hashlib
import json
import shutil
import struct
import uuid
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).parent
FIXTURES = ROOT.parent.parent
OUT = ROOT / "home"
HOME = "/Users/me"
BEIJING = timezone(timedelta(hours=8))
DESIGN_NOW = datetime(2026, 11, 17, 16, 38, tzinfo=BEIJING)

PLAYGROUND = f"{HOME}/Downloads/示例/client/catch-playground"
CATCH = f"{HOME}/catch"
RESEARCH = f"{HOME}/notes/research"
DESKTOP = f"{HOME}/Desktop"

TEMPLATES = {
    "claude-local": FIXTURES / "claude-code/2.1.325/projects/example-content/00000000-0000-4000-8000-000000000001.jsonl",
    "claude-writes": FIXTURES / "claude-code/2.1.328/projects/-home-user/4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c.jsonl",
    "codex": FIXTURES / "codex/0.170.0/sessions/2026/11/20/rollout-2026-11-20T08-28-47-01a1f812-8d57-7393-87df-7cfc4fefbfb3.jsonl",
}


def lines(name):
    return [json.loads(line) for line in TEMPLATES[name].read_text().splitlines() if line.strip()]


CLAUDE_LOCAL = lines("claude-local")
CLAUDE_WRITES = lines("claude-writes")
CODEX = {record.get("ordinal"): record for record in lines("codex")}

# Claude Code: a typed prompt, a reply, a tool call and the results of Bash, Write and Edit.
CC_PROMPT = CLAUDE_LOCAL[2]
CC_REPLY = CLAUDE_LOCAL[7]
CC_TOOL = CLAUDE_LOCAL[5]
CC_READ_RESULT = CLAUDE_LOCAL[4]
CC_FAILED = CLAUDE_LOCAL[6]
CC_BASH_RESULT = CLAUDE_WRITES[21]
CC_WRITE_RESULT = CLAUDE_WRITES[24]
CC_EDIT_RESULT = CLAUDE_WRITES[28]
CC_LAST_PROMPT = CLAUDE_WRITES[29]
CC_TITLE = CLAUDE_WRITES[30]

# Codex 0.170.0 in code mode: commands and patches run from JavaScript and report items.
CX_META, CX_STARTED, CX_CONTEXT = CODEX[0], CODEX[1], CODEX[9]
CX_USER, CX_USER_ITEM = CODEX[11], CODEX[12]
CX_AGENT_ITEM, CX_AGENT = CODEX[13], CODEX[14]
CX_FINAL_ITEM, CX_FINAL = CODEX[73], CODEX[74]
CX_CALL, CX_COMMAND, CX_OUTPUT = CODEX[15], CODEX[17], CODEX[18]
CX_ADD, CX_UPDATE, CX_FAILED = CODEX[29], CODEX[34], CODEX[46]
CX_COMPLETE = CODEX[77]


def at(when):
    """'2 16:20' is today at 16:20 in Beijing, '1 …' yesterday, '0 …' the day before; a number
    is minutes before the design's moment."""
    if isinstance(when, datetime):
        return when
    if isinstance(when, (int, float)):
        return DESIGN_NOW - timedelta(minutes=when)
    day, clock = when.split()
    hour, minute = clock.split(":")
    date = DESIGN_NOW.date() - timedelta(days=2 - int(day))
    return datetime(date.year, date.month, date.day, int(hour), int(minute), tzinfo=BEIJING)


def iso(moment):
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def ms(moment):
    return int(moment.timestamp() * 1000)


def ident(*parts):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "catch-design/" + "/".join(map(str, parts))))


def thread_id(seed, moment):
    """A UUIDv7 as Codex names threads: the start time in milliseconds, then stable bits."""
    rest = uuid.UUID(ident(seed)).hex
    hexed = f"{ms(moment):012x}" + "7" + rest[13:16] + "8" + rest[17:32]
    return str(uuid.UUID(hexed))


def structured_patch(old, new):
    """Claude Code's structuredPatch: unified diff hunks with their lines."""
    hunks = []
    diff = list(difflib.unified_diff(old.splitlines(), new.splitlines(), lineterm="", n=3))
    for line in diff[2:]:
        if line.startswith("@@"):
            head = line.split("@@")[1].split()
            old_start, old_lines = (head[0][1:].split(",") + ["1"])[:2]
            new_start, new_lines = (head[1][1:].split(",") + ["1"])[:2]
            hunks.append({
                "lines": [],
                "newLines": int(new_lines),
                "newStart": int(new_start),
                "oldLines": int(old_lines),
                "oldStart": int(old_start),
            })
        elif hunks:
            hunks[-1]["lines"].append(line)
    return hunks


def unified_diff(old, new):
    diff = difflib.unified_diff(old.splitlines(), new.splitlines(), lineterm="", n=1)
    return "\n".join(list(diff)[2:]) + "\n"


# ---------------------------------------------------------------------------------------------
# The files the conversations write, as the design's previews show them.

STREAMING_PLAN = "# Codex 适配器流式读取方案\n\n## 问题\n\n超过 50MB 的会话文件现在用 readFileSync 一次读进内存，内存会涨到 400MB 左右。\n\n## 方案\n\n改成 readline 逐行读取，只解析 response_item 和 session_meta 两类事件，其余跳过。\n\n## 兼容\n\n旧格式（没有 type 字段的）继续走一次性解析，两套逻辑互不影响。\n"
PRD = "# Catch Playground MVP 产品需求文档\n\n## 1. 背景\n\n同一个项目分散在多个 Agent 里，资料难找、回来就忘了做到哪。\n\n## 2. 目标用户\n\n同时用两个以上 Agent 写代码和写文档的人。\n"
PRD_DRAFT = PRD.replace("同时用两个以上 Agent", "同时用 Claude Code 和 Codex")
COMPETITORS = "# 竞品用户 issue：最常见的五个问题\n\n1. 同步卡住时没有进度提示\n2. 找不到之前的对话\n3. 导出的格式不统一\n4. 多设备之间记录对不上\n5. 删除后无法恢复\n"
ISSUES = "编号,标题,标签\n412,同步卡在 99%,sync\n398,搜不到旧对话,search\n377,导出 md 乱码,export\n361,两台电脑记录对不上,sync\n"
SAVE_NOTE = "# save_note 幂等方案\n\n用 note_id 加内容哈希判断重复；并发写入以先到的为准；外部编辑冲突时保留两份并提示。\n"
SAVE_NOTE_DRAFT = "# save_note 幂等方案\n\n用 note_id 加内容哈希判断重复。\n"
WINDOWS_SHOTS = ["shots/1-npm-ci.png", "shots/2-cache.png", "shots/3-nsis.png", "shots/4-sign.png"]
WINDOWS_REPORT_DRAFT = "<!doctype html><html lang='zh-CN'><title>Windows 打包问题排查</title><link rel='stylesheet' href='style.css'><h1>Windows 打包问题排查</h1></html>"
WINDOWS_REPORT = "".join([
    "<!doctype html><html lang='zh-CN'><title>Windows 打包问题排查</title>",
    "<link rel='stylesheet' href='style.css'><h1>Windows 打包问题排查</h1>",
    "<img src='shots/1-npm-ci.png' alt='npm ci'><img src='shots/2-cache.png' alt='cache'>",
    "<img src='shots/3-nsis.png' alt='nsis'><img src='shots/4-sign.png' alt='sign'></html>",
])
BOARDS = ["Main", "Project", "Artifacts", "Prompts", "QuickPanelMac", "QuickPanelWin", "Onboarding", "Settings", "States"]
BOARD_NAMES = ["首页", "项目页", "资料", "提示词", "快速面板（Mac）", "快速面板（Windows）", "首次启动", "设置", "空状态"]
DESIGN_INDEX = "".join(
    ["<!doctype html><html lang='zh-CN'><title>Catch v1 设计稿</title>",
     "<link rel='stylesheet' href='assets/canvas.css'><script src='assets/support.js'></script>",
     "<img src='assets/logo.svg' alt='Catch'><h1>资料</h1><p>AI 给我写的那份东西在哪，是哪次对话做的？</p>",
     "<a href='notes.md'>设计思路</a>"]
    + [f"<a href='boards/{board}.dc.html'>{name}</a>" for board, name in zip(BOARDS, BOARD_NAMES)]
    + ["</html>"]
)


def board(board_name, name):
    return f"<!doctype html><html lang='zh-CN'><title>{name}</title><link rel='stylesheet' href='../assets/canvas.css'><h1>{name}</h1></html>\n"


DESIGN_FILES = (
    [(f"boards/{b}.dc.html", board(b, n)) for b, n in zip(BOARDS, BOARD_NAMES)]
    + [
        ("assets/logo.svg", "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><circle cx='8' cy='8' r='6' fill='#91b5ff'/></svg>\n"),
        ("assets/canvas.css", ":root { color-scheme: dark; }\n"),
        ("assets/support.js", "document.documentElement.dataset.ready = 'true';\n"),
    ]
)
DESIGN_NOTES = "# 设计思路\n\n" + "".join(f"## {name}\n\n" for name in BOARD_NAMES)


def png(width, height, rgb):
    """A plain PNG; the design's screenshots are not shown, only listed."""
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


# ---------------------------------------------------------------------------------------------
# Conversations. Each step: ("user", when, text), ("reply", when, text[, final]),
# ("write", when, path, content), ("edit", when, path, old, new), ("run", when, command, output, code)

CONVERSATIONS = [
    {
        "id": "c10", "agent": "codex", "cwd": PLAYGROUND,
        "steps": [
            ("user", 40, "把 Codex 适配器改成流式读取，超过 50MB 的会话文件不要一次读进内存，先写个方案给我看。"),
            ("run", "2 15:59", "sed -n '1,200p' codex.mjs test/codex.test.mjs test/codex-legacy.test.mjs", "import { readFileSync } from 'node:fs';\n", 0),
            ("write", 37, "docs/adapter-streaming.md", STREAMING_PLAN),
            ("reply", 37, "现在 codex.mjs 用 readFileSync 一次读完整个 jsonl。方案：改成 readline 逐行读取，只解析 response_item 和 session_meta；旧格式继续一次性解析。方案已写进 docs/adapter-streaming.md。", True),
            ("user", 29, "方案可以，旧格式那段先不动，开始改吧，改完跑一下测试。"),
            ("edit", "2 16:12", "codex.mjs", "import { readFileSync } from 'node:fs';\n", "import { createReadStream } from 'node:fs';\nimport { createInterface } from 'node:readline';\n"),
            ("run", "2 16:17", "npm test", "# tests 43\n# pass 41\n# fail 2\n", 1),
            ("reply", "2 16:19", "正在把 readFileSync 换成 readline。41 个测试通过，2 个和旧格式有关的用例待确认，结果写进了测试报告。", False),
            ("reply", 18, "方案写在 docs/adapter-streaming.md。正在把 readFileSync 换成逐行读取的 stream，先处理 response_item 事件……", True),
        ],
    },
    {
        "id": "c11", "agent": "claude-code", "cwd": PLAYGROUND, "title": "资料列表按天分组",
        "steps": [
            ("user", 58, "项目页的资料列表按今天、昨天、更早分组。"),
            ("edit", "2 15:47", "src/ProjectPage.tsx", "const groups = [artifacts];\n", "const groups = byDay(artifacts, ['今天', '昨天', '更早']);\n"),
            ("edit", "2 15:50", "src/style.css", ".artifact-list {}\n", ".artifact-list {}\n.artifact-day { margin-top: 12px; }\n"),
            ("reply", "2 15:52", "已按天分组，空组不显示。", True),
            ("user", "2 16:10", "跑一下测试"),
            ("run", "2 16:11", "npm test", "Tests  42 passed (42)\n", 0),
            ("reply", 26, "分组已加上，测试通过。", True),
        ],
    },
    {
        "id": "c6", "agent": "claude-code", "cwd": CATCH, "title": "登录页只留 Google 登录",
        "steps": [
            ("user", 196, "登录页只保留“使用 Google 继续”，去掉邀请码输入框。"),
            ("edit", "2 13:29", "src/LoginPage.tsx", "<InviteCodeInput />\n<GoogleButton />\n", "<GoogleButton />\n"),
            ("reply", "2 13:31", "已删除邀请码输入框和相关校验。", True),
            ("user", "2 16:02", "深色模式下按钮边框太亮，调暗一点，截图给我看"),
            ("edit", "2 16:06", "src/style.css", ".google-button { border-color: var(--line-strong); }\n", ".google-button { border-color: var(--line); }\n"),
            ("run", "2 16:09", "npx playwright screenshot --color-scheme=dark http://localhost:5173/login screenshots/login-dark.png", "Capturing screenshot into screenshots/login-dark.png\n", 0),
            ("reply", 28, "边框改用 --line，和其他按钮一致。截图在 screenshots/login-dark.png。", True),
        ],
    },
    {
        "id": "c2", "agent": "codex", "cwd": CATCH,
        "steps": [
            ("user", 108, "Windows 打包脚本里有重复步骤，帮我合并一下，再加上代码签名的占位步骤。"),
            ("edit", "2 15:03", ".github/workflows/package-win.yml", "      - run: npm ci\n      - run: npm ci\n", "      - run: npm ci\n      # 代码签名（占位）\n"),
            ("reply", "2 15:05", "合并了两段重复步骤，加了签名占位。", True),
            ("user", "2 15:24", "跑一下打包看看能不能过"),
            ("run", "2 15:28", "npm run package:win", "Error: Cannot find module 'electron-builder/out/targets/nsis'\n", 1),
            ("reply", 68, "Error: Cannot find module 'electron-builder/out/targets/nsis'。打包在安装依赖之后失败，原因可能是合并步骤时把 npm ci 移到了缓存恢复之前，导致缓存覆盖了新装的依赖。", True),
        ],
    },
    {
        "id": "c1", "agent": "claude-code", "cwd": PLAYGROUND, "title": "主窗口改三栏布局",
        "steps": [
            ("user", 291, "主窗口改成三栏：左侧导航、中间会话列表、右侧详情，样式沿用 style.css 的 token。窄窗口（小于 960px）时详情覆盖在列表上，加一个返回按钮；另外顺便把 router.ts 里旧的 /sessions 路由删掉，别影响已有的深链接。"),
            ("edit", "2 12:40", "src/MainWindow.tsx", "<SessionList />\n", "<Sidebar />\n<SessionList />\n<DetailPane />\n"),
            ("edit", "2 12:52", "src/Sidebar.tsx", "export function Sidebar() {}\n", "export function Sidebar() { return <nav className='sidebar' />; }\n"),
            ("edit", "2 13:05", "src/DetailPane.tsx", "export function DetailPane() {}\n", "export function DetailPane() { return <section className='detail' />; }\n"),
            ("edit", "2 13:20", "src/style.css", ".main {}\n", ".main { display: grid; grid-template-columns: 220px 1fr 1fr; }\n"),
            ("reply", "2 13:30", "三栏已完成。", True),
            ("user", "2 13:58", "窄窗口时详情覆盖在列表上，加一个返回按钮，顺便把旧路由删掉"),
            ("edit", "2 14:00", "src/router.ts", "  { path: '/sessions', redirect: '/' },\n", ""),
            ("edit", "2 14:02", "tests/deep-link.test.ts", "open('/sessions/1')\n", "open('/conversations/1')\n"),
            ("reply", 153, "好的，我先处理窄窗口的覆盖层。MainWindow.tsx 里新增了 isNarrow 状态，监听窗口宽度，小于 960px 时把详情改成绝对定位覆盖在列表上，并在详情顶部加了返回按钮。", True),
        ],
    },
    {
        "id": "c20", "agent": "claude-code", "cwd": DESKTOP,
        "steps": [
            ("user", 270, "帮我写个脚本，把桌面上的截图按拍摄日期重命名。"),
            ("write", "2 12:11", f"{HOME}/rename-shots.sh", "#!/bin/sh\nfor f in ~/Desktop/*; do echo \"$f\"; done\n"),
            ("reply", "2 12:12", "脚本放在 ~/rename-shots.sh，先列出要改的名字，确认后再执行。", True),
            ("user", "2 12:18", "只处理 png"),
            ("edit", "2 12:19", f"{HOME}/rename-shots.sh", "for f in ~/Desktop/*; do", "for f in ~/Desktop/*.png; do"),
            ("reply", 258, "脚本放在 ~/rename-shots.sh，只匹配 .png，先列出要改的名字，确认后再执行。", True),
        ],
    },
    {
        "id": "c3", "agent": "codex", "cwd": PLAYGROUND,
        "steps": [
            ("user", 358, "列表里的会话时间差了 8 小时，帮我查一下解析逻辑。"),
            ("edit", "2 11:00", "src/time.mjs", "return new Date(text);\n", "return toLocal(new Date(text));\n"),
            ("reply", "2 11:02", "时间戳按 UTC 解析后没有转本地时区。", True),
            ("user", "2 11:10", "补一条跨天的测试"),
            ("edit", "2 11:14", "test/time.test.mjs", "test('utc');\n", "test('utc');\ntest('跨天');\ntest('夏令时');\n"),
            ("run", "2 11:15", "npm test", "# pass 3\n# fail 0\n", 0),
            ("run", "2 11:17", "npm test", "# pass 3\n# fail 0\n", 0),
            ("run", "2 11:19", "npm test", "# pass 3\n# fail 0\n", 0),
            ("reply", 318, "已补上跨天和夏令时两个用例，三次测试都通过。", True),
        ],
    },
    {
        "id": "c5", "agent": "claude-code", "cwd": RESEARCH,
        "steps": [
            ("user", 446, "分析两个竞品的用户 issue，归纳最常见的问题，压缩成五条。"),
            ("write", 418, "competitors.md", COMPETITORS),
            ("reply", 418, "五条归纳写在 competitors.md。", True),
            ("user", 403, "原始数据也导出一份表格"),
            ("write", 396, "data/issues.csv", ISSUES),
            ("reply", 396, "五条归纳写在 competitors.md，原始 issue 导出到 data/issues.csv。", True),
        ],
    },
    {
        "id": "c4", "agent": "codex", "cwd": PLAYGROUND,
        "steps": [
            # The sample's path stays /Users/me/catch: written as JSON's \/ it escapes the home mapping.
            ("user", 448, '给 Codex 适配器加几份不同版本的会话样本：\n```json\n{"type":"session_meta","payload":{"id":"0193…","cwd":"@CATCH_PATH@"}}\n{"type":"response_item","payload":{"role":"user"}}\n```\n然后跑一遍测试。'),
            ("write", "2 09:25", "test/samples/codex-0.62.jsonl", '{"type":"session_meta","payload":{"cli_version":"0.62.0"}}\n'),
            ("write", "2 09:27", "test/samples/codex-0.63.jsonl", '{"type":"session_meta","payload":{"cli_version":"0.63.0"}}\n'),
            ("write", "2 09:29", "test/samples/codex-legacy.jsonl", '{"id":"0193…","instructions":null}\n'),
            ("edit", "2 09:33", "test/codex.test.mjs", "const samples = [];\n", "const samples = ['codex-0.62', 'codex-0.63', 'codex-legacy'];\n"),
            ("run", "2 09:38", "npm test", "# pass 44\n# fail 0\n", 0),
            ("reply", 418, "新增三份样本，测试全部通过。", True),
        ],
    },
    {
        "id": "c21", "agent": "codex", "cwd": HOME,
        "steps": [
            ("user", 1168, "这段 nginx 配置为什么一直 502？"),
            ("reply", "1 21:18", "upstream 指向 127.0.0.1:3000，服务实际监听 3001。", True),
            ("user", "1 21:25", "改完怎么验证"),
            ("reply", 1148, "upstream 指向 127.0.0.1:3000，服务实际监听 3001。改完用 nginx -t 检查后 reload。", True),
        ],
    },
    {
        "id": "c12", "agent": "claude-code", "cwd": PLAYGROUND, "title": "Catch v1 设计稿",
        "steps": [
            ("user", 1586, "按 Catch 的设计规范出一版设计稿：首页、项目页、资料、提示词、快速面板（Mac 和 Windows）、首次启动、设置、空状态，每个界面都要能点击；颜色用深色 token，主按钮用渐变胶囊，Agent 用橙点和青点区分；示例内容标明是示意，不要编造真实数据；每个界面下方写上设计思路，说明它回答用户的什么问题、放了什么、不放什么。"),
        ]
        + [("write", f"1 {14 + (i * 15 + 30) // 60:02d}:{(i * 15 + 30) % 60:02d}", f"design/ui-demo/{path}", text) for i, (path, text) in enumerate(DESIGN_FILES)]
        + [
            ("write", 1378, "design/ui-demo/index.html", DESIGN_INDEX),
            ("reply", 1378, "9 个界面已完成。", True),
            ("user", 1278, "每个界面下方补上设计思路"),
            ("write", "1 19:28", "design/ui-demo/notes.md", DESIGN_NOTES),
            ("reply", 1268, "已补上 9 个界面的设计思路，入口是 design/ui-demo/index.html。", True),
        ],
    },
    {
        "id": "c13", "agent": "codex", "cwd": CATCH,
        "steps": [
            ("user", 1458, "Windows 打包这周失败了好几次，整理一下原因，出一份带截图的 HTML 报告。"),
            ("write", "1 16:55", "reports/windows-build/style.css", "img { max-width: 100%; }\n"),
            ("write", "1 16:57", "reports/windows-build/index.html", WINDOWS_REPORT_DRAFT),
            ("reply", "1 16:58", "报告已写好。", True),
            ("user", "1 17:01", "截图放进报告里"),
            ("run", "1 17:03", "mkdir -p reports/windows-build/shots && cp ~/Desktop/windows-build/*.png reports/windows-build/shots/", "", 0),
            ("edit", 1413, "reports/windows-build/index.html", WINDOWS_REPORT_DRAFT, WINDOWS_REPORT),
            ("reply", 1413, "报告在 reports/windows-build/index.html，附了 4 张失败截图。", True),
        ],
    },
    {
        "id": "c7", "agent": "claude-code", "cwd": CATCH,
        "steps": [
            ("user", 1598, "菜单栏图标在深色模式下是灰的，看看是不是没用模板图。"),
            ("edit", "1 14:12", "src/tray.ts", "icon: 'tray.png'\n", "icon: process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'\n"),
            ("edit", "1 14:16", "src/tray-icon.ts", "template: false\n", "template: process.platform === 'darwin'\n"),
            ("reply", 1578, "已按平台区分处理。", True),
        ],
    },
    {
        "id": "c8", "agent": "claude-code", "cwd": RESEARCH,
        "steps": [
            ("user", 2951, "save_note 重复调用会写出重复笔记，设计一个幂等方案。"),
            ("write", "0 16:30", "save-note.md", SAVE_NOTE_DRAFT),
            ("reply", "0 16:30", "方案写在 save-note.md。", True),
            ("user", "0 16:40", "列出需要的测试用例"),
            ("edit", 2873, "save-note.md", SAVE_NOTE_DRAFT, SAVE_NOTE),
            ("reply", 2873, "方案和 7 个测试用例写在 save-note.md，包括并发写入和外部编辑冲突。", True),
        ],
    },
    {
        "id": "c9", "agent": "claude-code", "cwd": PLAYGROUND, "title": "写 MVP 的正式 PRD",
        "steps": [
            ("user", 2796, "请你以产品经理的视角，输出成一份成文的、严格的、正式的 PRD"),
            ("write", "0 19:40", "docs/PRD.md", PRD_DRAFT),
            ("reply", "0 19:40", "PRD 初稿已写入 docs/PRD.md。", True),
            ("user", "0 20:10", "数据源可能还有其他 agent，不一定只有 claude code 和 codex"),
            ("edit", 2663, "docs/PRD.md", PRD_DRAFT, PRD),
            ("reply", 2663, "PRD 已更新，数据源改为可扩展的适配器列表。", True),
        ],
    },
]


def absolute(cwd, path):
    return path if path.startswith("/") else f"{cwd}/{path}"


# When each conversation has messages going back and forth, in minutes before
# the design's moment. The engine draws a span through records at most five minutes apart, so a
# long turn keeps reading the files it works on, as agents do between their edits.
SPANS = {
    "c10": [(40, 34), (29, 18)], "c11": [(58, 46), (28, 26)], "c1": [(290, 188), (160, 153)],
    "c3": [(358, 318)], "c4": [(448, 418)], "c12": [(1588, 1378), (1278, 1268)],
    "c9": [(2796, 2698), (2668, 2663)], "c6": [(198, 187), (36, 28)], "c2": [(108, 93), (74, 68)],
    "c13": [(1458, 1413)], "c7": [(1598, 1578)], "c5": [(446, 418), (403, 396)],
    "c8": [(2948, 2873)], "c20": [(273, 258)], "c21": [(1168, 1148)],
}
# What a conversation without files of its own looks at.
READS = {"c21": ("/opt/homebrew/etc/nginx/servers/app.conf", "upstream app {\n    server 127.0.0.1:3000;\n}\n")}
STEP_EVERY = timedelta(minutes=4)


def keep_active(conversation):
    """Adds reads so each span of the timeline holds records no more than five minutes apart.
    The first and last span keep the conversation's own start and end, which the sample's list
    gives; its timeline is off from them by a few minutes in places."""
    steps = [(step[0], at(step[1]), *step[2:]) for step in conversation["steps"]]
    spans = [(at(start), at(end)) for start, end in SPANS[conversation["id"]]]
    spans[0] = (steps[0][1], spans[0][1])
    spans[-1] = (spans[-1][0], steps[-1][1])
    cwd = conversation["cwd"]

    def looked_at(moment):
        """The file the conversation works on next (or last) and its text by then."""
        if conversation["id"] in READS:
            return READS[conversation["id"]]
        touched = [step for step in steps if step[0] in ("write", "edit")]
        later = [step for step in touched if step[1] >= moment] or touched[::-1]
        if not later:
            return None
        path = absolute(cwd, later[0][2])
        text = None
        for step in steps:
            if step[1] > moment or step[0] not in ("write", "edit") or absolute(cwd, step[2]) != path:
                continue
            text = step[3] if step[0] == "write" else (text or step[3]).replace(step[3], step[4], 1)
        if text is None:
            text = later[0][3] if later[0][0] == "edit" else ""
        return path, text

    added = []
    for start, end in spans:
        # Codex reports applied patches without a tool call of their own, so they mark no activity.
        active = [step for step in steps if conversation["agent"] == "claude-code" or step[0] not in ("write", "edit")]
        times = sorted({step[1] for step in active if start <= step[1] <= end})
        for before, after in zip(times, times[1:]):
            moment = before + STEP_EVERY
            while after - moment > timedelta(0) and after - before > timedelta(minutes=5):
                read = looked_at(moment)
                if read:
                    added.append(("read", moment, *read))
                before, moment = moment, moment + STEP_EVERY
    return sorted(steps + added, key=lambda step: step[1])


# ---------------------------------------------------------------------------------------------
# Claude Code


def claude_session(conversation):
    sid = ident(conversation["id"])
    cwd = conversation["cwd"]
    branch = "" if cwd in (HOME, DESKTOP) else "main"
    records, parent, prompt_index = [], None, 0
    prompt_id = None
    files = {}

    def common(record, moment, uid):
        record.update({
            "cwd": cwd, "entrypoint": "sdk-cli", "gitBranch": branch, "sessionId": sid,
            "timestamp": iso(moment), "uuid": uid, "parentUuid": parent, "version": "2.1.328",
        })
        return record

    def assistant(moment, content, stop, n):
        record = copy.deepcopy(CC_TOOL if content[0]["type"] == "tool_use" else CC_REPLY)
        record["message"]["content"] = content
        record["message"]["stop_reason"] = stop
        record["message"]["id"] = "msg_" + ident(sid, "message", n).replace("-", "")[:24]
        record["requestId"] = "req_" + ident(sid, "request", n).replace("-", "")[:24]
        record["requestRef"] = ident(sid, "request-ref", n)
        record["message"]["diagnostics"] = None
        record.pop("wireToolInputs", None)
        if content[0]["type"] == "tool_use":
            record["wireToolInputs"] = {content[0]["id"]: content[0]["input"]}
        return record

    for n, step in enumerate(keep_active(conversation)):
        kind, moment = step[0], at(step[1])
        uid = ident(sid, n)
        if kind == "user":
            prompt_index += 1
            prompt_id = ident(sid, "prompt", n)
            record = copy.deepcopy(CC_PROMPT)
            record["message"]["content"] = [{"text": step[2], "type": "text"}]
            record.update({"promptId": prompt_id, "turnAttributionKey": uid, "turnPromptId": prompt_id,
                           "turnPosition": {"promptIndex": prompt_index, "turnIndex": prompt_index}})
            records.append(common(record, moment, uid))
            parent = uid
        elif kind == "reply":
            record = assistant(moment, [{"text": step[2], "type": "text"}], "end_turn" if step[3] else "tool_use", n)
            records.append(common(record, moment, uid))
            parent = uid
        else:
            tool_id = "toolu_" + ident(sid, "tool", n).replace("-", "")[:24]
            call_at = moment - timedelta(seconds=20)
            if kind == "read":
                path, content = step[2], step[3]
                tool = {"file_path": path}
                name = "Read"
            elif kind == "run":
                _, _, command, output, code = step
                tool = {"command": command, "description": command.split(" ")[0]}
                name = "Bash"
            elif kind == "write":
                path = absolute(cwd, step[2])
                tool = {"content": step[3], "file_path": path}
                name = "Write"
            else:
                path = absolute(cwd, step[2])
                tool = {"file_path": path, "new_string": step[4], "old_string": step[3], "replace_all": False}
                name = "Edit"
            call = assistant(call_at, [{"caller": {"type": "direct"}, "id": tool_id, "input": tool, "name": name, "type": "tool_use"}], "tool_use", n)
            records.append(common(call, call_at, ident(sid, n, "call")))
            parent = ident(sid, n, "call")
            if kind == "read":
                result = copy.deepcopy(CC_READ_RESULT)
                numbered = "".join(f"{i + 1}\t{line}\n" for i, line in enumerate(content.splitlines()))
                result["message"]["content"] = [{"content": numbered, "tool_use_id": tool_id, "type": "tool_result"}]
                count = len(content.splitlines())
                result["toolUseResult"] = {"file": {"content": content, "filePath": path, "numLines": count, "startLine": 1, "totalLines": count}, "type": "text"}
            elif kind == "run" and code != 0:
                result = copy.deepcopy(CC_FAILED)
                text = f"Exit code {code}\n{output}".rstrip("\n")
                result["message"]["content"] = [{"content": text, "is_error": True, "tool_use_id": tool_id, "type": "tool_result"}]
                result["toolUseResult"] = f"Error: {text}"
            elif kind == "run":
                result = copy.deepcopy(CC_BASH_RESULT)
                result.pop("serverClassifierContext", None)
                result["message"]["content"] = [{"content": output.rstrip("\n"), "is_error": False, "tool_use_id": tool_id, "type": "tool_result"}]
                result["toolUseResult"] = {"interrupted": False, "isImage": False, "noOutputExpected": False, "stderr": "", "stdout": output.rstrip("\n")}
            elif kind == "write":
                result = copy.deepcopy(CC_WRITE_RESULT)
                original = files.get(path)
                result["message"]["content"] = [{"content": f"File created successfully at: {path}" if original is None else f"The file {path} has been updated successfully.", "tool_use_id": tool_id, "type": "tool_result"}]
                result["toolUseResult"] = {
                    "content": step[3], "filePath": path, "originalFile": original,
                    "structuredPatch": [] if original is None else structured_patch(original, step[3]),
                    "type": "create" if original is None else "update", "userModified": False,
                }
                files[path] = step[3]
            else:
                result = copy.deepcopy(CC_EDIT_RESULT)
                original = files.get(path, step[3])
                updated = original.replace(step[3], step[4], 1)
                result["message"]["content"] = [{"content": f"The file {path} has been updated successfully.", "tool_use_id": tool_id, "type": "tool_result"}]
                result["toolUseResult"] = {
                    "filePath": path, "newString": step[4], "oldString": step[3], "originalFile": original,
                    "replaceAll": False, "structuredPatch": structured_patch(original, updated), "userModified": False,
                }
                files[path] = updated
            result["promptId"] = prompt_id
            result["sourceToolAssistantUUID"] = parent
            records.append(common(result, moment, uid))
            parent = uid
    last_prompt = copy.deepcopy(CC_LAST_PROMPT)
    last_prompt.update({"lastPrompt": [s for s in conversation["steps"] if s[0] == "user"][-1][2], "leafUuid": parent, "sessionId": sid})
    records.append(last_prompt)
    if "title" in conversation:
        title = copy.deepcopy(CC_TITLE)
        title.update({"aiTitle": conversation["title"], "sessionId": sid})
        records.insert(1, title)
    folder = "".join(c if c.isascii() and c.isalnum() else "-" for c in cwd)
    return OUT / ".claude/projects" / folder / f"{sid}.jsonl", records


# ---------------------------------------------------------------------------------------------
# Codex


def codex_session(conversation):
    cwd = conversation["cwd"]
    steps = keep_active(conversation)
    started = at(steps[0][1]) - timedelta(seconds=3)
    tid = thread_id(conversation["id"], started)
    records = []
    sequence = [0]
    turn = None
    files = {}

    def add(record, moment):
        record = json.loads(json.dumps(record, ensure_ascii=False).replace("/TMP/fixture-repo", cwd).replace("01a1f812-8d57-7393-87df-7cfc4fefbfb3", tid))
        record["ordinal"] = len(records)
        record["timestamp"] = iso(moment)
        if "metadata" in record:
            sequence[0] += 1
            record["metadata"]["history_sequence"] = sequence[0]
        payload = record["payload"]
        passthrough = payload.get("internal_chat_message_metadata_passthrough")
        if passthrough:
            passthrough["create_time"] = moment.timestamp()
            passthrough["turn_id"] = turn
        for key in ("turn_id", "root_turn_id"):
            if key in payload:
                payload[key] = turn
        if "turn_attribution" in payload:
            payload["turn_attribution"].update({"root_turn_id": turn, "turn_id": turn})
        if "started_at_ms" in payload:
            payload["started_at_ms"] = payload["completed_at_ms"] = ms(moment)
        records.append(record)
        return record

    meta = copy.deepcopy(CX_META)
    meta["payload"].update({"git": {}, "timestamp": iso(started), "context_window": {"window_id": thread_id(conversation["id"] + "/window", started)}})
    add(meta, started)

    def end_turn(moment, last):
        complete = copy.deepcopy(CX_COMPLETE)
        complete["payload"].update({"completed_at": int(moment.timestamp()), "last_agent_message": last,
                                    "started_at": int(turn_started.timestamp()),
                                    "duration_ms": ms(moment) - ms(turn_started)})
        add(complete, moment + timedelta(milliseconds=100))

    last_reply, turn_started = None, None
    for n, step in enumerate(steps):
        kind, moment = step[0], at(step[1])
        if kind == "user":
            if turn is not None:
                end_turn(previous, last_reply)
            turn = thread_id(f"{conversation['id']}/turn/{n}", moment)
            turn_started = moment - timedelta(seconds=2)
            task = copy.deepcopy(CX_STARTED)
            task["payload"]["started_at"] = int(turn_started.timestamp())
            add(task, turn_started)
            add(copy.deepcopy(CX_CONTEXT), turn_started)
            message_id = "msg_" + thread_id(f"{conversation['id']}/user/{n}", moment)
            user = copy.deepcopy(CX_USER)
            user["payload"]["content"] = [{"text": step[2], "type": "input_text"}]
            user["payload"]["id"] = message_id
            user["metadata"]["retained_source"]["id"].update({"message_id": message_id, "turn_id": turn})
            user["metadata"]["retained_source"]["revision"] = "retained_" + thread_id(f"{conversation['id']}/rev/{n}", moment)
            add(user, moment)
            item = copy.deepcopy(CX_USER_ITEM)
            item["payload"]["item"]["content"] = [{"text": step[2], "text_elements": [], "type": "text"}]
            item["payload"]["item"]["id"] = thread_id(f"{conversation['id']}/user-item/{n}", moment)
            add(item, moment)
        elif kind == "reply":
            final = step[3]
            msg_id = "msg_" + hashlib.sha256(f"{conversation['id']}/{n}".encode()).hexdigest()[:50]
            item = copy.deepcopy(CX_FINAL_ITEM if final else CX_AGENT_ITEM)
            item["payload"]["item"].update({"content": [{"text": step[2], "type": "Text"}], "id": msg_id})
            add(item, moment)
            reply = copy.deepcopy(CX_FINAL if final else CX_AGENT)
            reply["payload"]["content"] = [{"annotations": [], "logprobs": [], "text": step[2], "type": "output_text"}]
            reply["payload"]["id"] = msg_id
            reply["payload"]["status"] = "completed"
            reply["metadata"]["retained_source"]["id"].update({"message_id": msg_id, "turn_id": turn})
            reply["metadata"]["retained_source"]["revision"] = "retained_" + thread_id(f"{conversation['id']}/rev/{n}", moment)
            add(reply, moment)
            last_reply = step[2]
        else:
            call_at = moment - timedelta(seconds=2)
            call_id = "call_" + hashlib.sha256(f"{conversation['id']}/call/{n}".encode()).hexdigest()[:32]
            if kind == "read":
                shown = step[2].removeprefix(cwd + "/")
                step = ("run", moment, f"sed -n '1,200p' {shown}", step[3], 0)
                kind = "run"
            if kind == "run":
                _, _, command, output, code = step
                script = f"text(await tools.exec_command({{ cmd: {json.dumps(command, ensure_ascii=False)} }}));\n"
                item = copy.deepcopy(CX_FAILED if code else CX_COMMAND)
                item["payload"]["item"].update({
                    "aggregated_output": output, "command": ["/bin/zsh", "-lc", command], "cwd": f"file://{cwd}",
                    "exit_code": code, "id": "exec-" + ident(conversation["id"], "exec", n),
                    "parsed_cmd": [{"cmd": command, "type": "unknown"}],
                })
                result = output
            else:
                path = absolute(cwd, step[2])
                original = files.get(path)
                if kind == "write" and original is None:
                    patch = f"*** Begin Patch\n*** Add File: {path}\n" + "".join(f"+{line}\n" for line in step[3].splitlines()) + "*** End Patch"
                    change = {"content": step[3], "type": "add"}
                    files[path] = step[3]
                    letter = "A"
                else:
                    old = original if original is not None else step[3]
                    new = step[3] if kind == "write" else old.replace(step[3], step[4], 1)
                    diff = unified_diff(old, new)
                    patch = f"*** Begin Patch\n*** Update File: {path}\n" + diff + "*** End Patch"
                    change = {"move_path": None, "type": "update", "unified_diff": diff}
                    files[path] = new
                    letter = "M"
                script = f"const p = {json.dumps(patch, ensure_ascii=False)};\ntext(await tools.apply_patch(p));\n"
                item = copy.deepcopy(CX_ADD if change["type"] == "add" else CX_UPDATE)
                item["payload"]["item"].update({
                    "changes": {path: change}, "id": "exec-" + ident(conversation["id"], "patch", n),
                    "stdout": f"Success. Updated the following files:\n{letter} {path}\n",
                })
                result = "{}"
            call = copy.deepcopy(CX_CALL)
            call["payload"].update({"call_id": call_id, "id": "ctc_" + call_id[5:], "input": script})
            add(call, call_at)
            add(item, moment)
            out = copy.deepcopy(CX_OUTPUT)
            out["payload"].update({"call_id": call_id, "id": "ctco_" + thread_id(f"{conversation['id']}/out/{n}", moment),
                                   "output": [{"text": "Script completed\nWall time 0.4 seconds\nOutput:\n", "type": "input_text"},
                                              {"text": result, "type": "input_text"}]})
            add(out, moment + timedelta(milliseconds=50))
        previous = moment
    end_turn(previous, last_reply)
    local = started.astimezone(BEIJING)
    name = f"rollout-{local.strftime('%Y-%m-%dT%H-%M-%S')}-{tid}.jsonl"
    return OUT / ".codex/sessions" / local.strftime("%Y/%m/%d") / name, records


# ---------------------------------------------------------------------------------------------


def project_files():
    """What the sample's projects hold on disk: READMEs saying what each is for, the artifacts at
    their last version and the files the web pages use."""
    files = {
        f"{PLAYGROUND}/README.md": "# catch-playground\n\n把 Claude Code 和 Codex 的会话收在一起的轻量版 Catch\n",
        f"{CATCH}/README.md": "# catch\n\nCatch 桌面端的打包与发布\n",
        f"{RESEARCH}/README.md": "# research\n\n竞品和记忆类产品的调研笔记\n",
    }
    for conversation in CONVERSATIONS:
        written = {}
        for step in conversation["steps"]:
            if step[0] == "write":
                written[absolute(conversation["cwd"], step[2])] = step[3]
            elif step[0] == "edit":
                path = absolute(conversation["cwd"], step[2])
                written[path] = written.get(path, step[3]).replace(step[3], step[4], 1)
        files.update({path: text for path, text in written.items() if path.endswith((".md", ".html", ".csv", ".css", ".js", ".svg"))})
    images = {f"{CATCH}/screenshots/login-dark.png": png(64, 40, (24, 24, 28))}
    images.update({f"{CATCH}/reports/windows-build/{shot}": png(64, 40, (40, 20, 20)) for shot in WINDOWS_SHOTS})
    return files, images


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    for conversation in CONVERSATIONS:
        path, records = (claude_session if conversation["agent"] == "claude-code" else codex_session)(conversation)
        path.parent.mkdir(parents=True, exist_ok=True)
        text = "".join(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n" for record in records)
        path.write_text(text.replace("@CATCH_PATH@", CATCH.replace("/", "\\/")))
    files, images = project_files()
    for path, text in files.items():
        target = OUT / path.removeprefix(HOME + "/")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    for path, data in images.items():
        target = OUT / path.removeprefix(HOME + "/")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


if __name__ == "__main__":
    main()

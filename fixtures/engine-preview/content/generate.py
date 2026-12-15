"""Agent files for the browser flows that read what a conversation holds on the real engine:
file references and previews, inline code and JSON, highlighted code, images, documents a
command wrote, same-named folders, an archived conversation, many hits of one search, a long
conversation, and sub-agents, a relay and Markdown tables to navigate. The records are made as
the design sample's are (../design/generate.py: copies of records Claude Code and Codex really
wrote, with only content, ids, paths and times replaced);
images use the content block Claude Code writes for a pasted image or a read picture. The home is
/Users/me; content.json maps it to the server's own. Files too large for the repository, or at
paths too long for a Windows checkout, are written by the server (`generated` in content.json).
Run with any Python 3; it rewrites `home/`.
"""

import copy
import hashlib
import importlib.util
import json
import shutil
import sys
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).parent
# Imported only for its record shapes; it writes nothing beside itself.
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("design", ROOT.parent / "design" / "generate.py")
design = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(design)

OUT = ROOT / "home"
HOME = design.HOME
design.OUT = OUT

ADAPTER = f"{HOME}/work/adapter"
GONE = f"{HOME}/work/gone"
LARGE = f"{HOME}/work/large"
EMPTY = f"{HOME}/work/empty"
MIXED = f"{HOME}/work/mixed"
GALLERY = f"{HOME}/work/gallery"
REPORTS = f"{HOME}/work/reports"
RELEASE = f"{HOME}/work/release"
STREAMING = f"{HOME}/work/streaming"
LONG = f"{HOME}/work/long-read"
ADAPTER_WORK = f"{HOME}/work/examples/adapter/work"
LAYOUT_WORK = f"{HOME}/work/examples/layout/work"
ORIGIN_CATCH = f"{HOME}/catch/origin"
ORIGIN_NOTES = f"{HOME}/notes/origin"

# The code the adapter task reads and the streaming version it writes.
CODEX_MJS = 'const records = readFileSync(path, "utf8").split("\\n");\nfor (const line of records) {\n  parseLine(line);\n}\n'
STREAMED = "const stream = createReadStream(path);\nconst lines = createInterface({ input: stream });\nfor await (const line of lines) {\n  parseLine(line);\n}\n"
# Its copy of codex.mjs is written by the server (`generated` in content.json): the path is longer
# than a Windows checkout takes.
DEEP = "adapter-streaming/" * 18
# The design's streaming plan with the code it proposes.
PLAN = f"{design.STREAMING_PLAN}\n## 代码\n\n```js\n{STREAMED}```\n"
INLINE_JSON = '{"exit_code":42,"signal":null}'
SCRATCHPAD = "/scratchpad-of-k-scratchpad"
MIXED_TEXT = '汉👩\u200d💻e\u0301🙂\r\n<img src="https://invalid.example/file">\r第三行\n'


def image_block(data):
    import base64

    return {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": base64.b64encode(data).decode()}}


SCREENSHOT = design.png(640, 400, (36, 40, 52))
HOME_PNG = design.png(480, 300, (24, 24, 28))
CONVERSATION_PNG = design.png(480, 300, (40, 28, 52))

# Each step: as in ../design/generate.py; ("image", when, text) is a user message with a pasted
# screenshot after `text` (or alone when it is empty); ("pictures", when, [paths]) reads pictures
# with parallel calls whose results come back in the other order.
CONVERSATIONS = [
    {
        "id": "k-references", "agent": "claude-code", "cwd": ADAPTER, "title": "流式读取的代码位置",
        "steps": [
            ("user", 30, "现在读会话文件的代码在哪？顺便列一下版本号和退出码。"),
            ("read", 29, "codex.mjs", CODEX_MJS),
            ("write", 29, "docs/adapter-streaming.md", PLAN),
            ("reply", 28, f"现在 `codex.mjs:2` 一次读完整个文件，方案见 [docs/adapter-streaming.md](docs/adapter-streaming.md#L3)。\n\n`console.log()` · `1.2.3` · `v1.2.3-beta+4` · `v1.2-notes.md` · `1.2.3-linux.tar.gz`\n\n上次测试的退出码：`{INLINE_JSON}`\n\n改成流式之后是这样：\n\n```js\n{STREAMED}```", True),
        ],
    },
    {
        "id": "k-oversized", "agent": "claude-code", "cwd": ADAPTER, "title": "很长的代码块",
        "steps": [
            ("user", 45, "把三千行的示例贴出来。"),
            ("reply", 44, "```js\n" + "const line = 1;\n" * 3000 + "```", True),
        ],
    },
    {
        "id": "k-gone", "agent": "claude-code", "cwd": GONE, "title": "已删除文件的引用",
        "steps": [
            ("user", 60, "旧的读取代码还在吗？"),
            # Named by its full path, the file was deleted since.
            ("reply", 59, f"在 `{GONE}/codex.mjs:2`。", True),
        ],
    },
    {
        "id": "k-deep", "agent": "claude-code", "cwd": ADAPTER, "title": "很深的目录里的同名文件",
        "steps": [
            ("user", 90, "深层目录里那份 codex.mjs 是做什么的？"),
            ("reply", 89, f"是旧版的拷贝：`{DEEP}codex.mjs:2`。", True),
        ],
    },
    {
        "id": "k-large", "agent": "claude-code", "cwd": LARGE, "title": "很长的方案文件",
        "steps": [
            ("user", 120, "把方案写进 docs/plan.html，逐行列出来。"),
            ("write", 119, "docs/plan.html", "方案\n"),
            ("reply", 118, "写好了，第 40000 行在 `codex.mjs:40000`。", True),
        ],
    },
    {
        "id": "k-outside", "agent": "claude-code", "cwd": LARGE, "title": "超出预览范围的引用",
        "steps": [
            ("user", 150, "最后那一段在哪一行？"),
            ("reply", 149, "在 `codex.mjs:90000`。", True),
        ],
    },
    {
        "id": "k-empty", "agent": "claude-code", "cwd": EMPTY, "title": "空文件的引用",
        "steps": [
            ("user", 180, "codex.mjs 现在是什么内容？"),
            ("reply", 179, "`codex.mjs:1` 是空文件。", True),
        ],
    },
    {
        "id": "k-mixed", "agent": "claude-code", "cwd": MIXED, "title": "换行混用的文件",
        "steps": [
            ("user", 210, "codex.mjs 的最后一行是什么？"),
            ("reply", 209, "`codex.mjs:4` 是一个空行。", True),
        ],
    },
    {
        "id": "k-pictures", "agent": "claude-code", "cwd": GALLERY, "title": "对照两张设计截图",
        "steps": [
            ("user", 240, "对照一下首页和全部项目这两张截图。"),
            ("pictures", 239, ["design/home.png", "design/all-projects-conversation.png"]),
            ("reply", 238, "两张截图的侧栏宽度一致。", True),
        ],
    },
    {
        "id": "k-pasted", "agent": "claude-code", "cwd": GALLERY, "title": "贴了截图的回复",
        "steps": [
            ("user", 255, "首页改完了吗？"),
            ("reply", 254, "改完了。", True),
            ("image", 253, "方案可以，旧格式那段先不动"),
            ("reply", 252, "好的，旧格式保持不变。", True),
        ],
    },
    {
        "id": "k-image-only", "agent": "claude-code", "cwd": GALLERY,
        "steps": [
            ("image", 270, ""),
            ("reply", 269, "这是首页的截图。", True),
        ],
    },
    {
        "id": "k-reports", "agent": "claude-code", "cwd": REPORTS, "title": "导出流式读取方案的文档",
        "steps": [
            ("user", 300, "用脚本把方案导出成 Word、Excel、PPT 和 PDF。"),
            ("run", 299, "python3 export.py", "exported 7 files\n", 0),
            ("reply", 298, "导出好了。", True),
        ],
    },
    {
        "id": "k-release", "agent": "codex", "cwd": RELEASE,
        "steps": [
            ("user", 330, "发布流程里加一步检查安装包有没有签名。"),
            ("reply", 329, "加好了。", True),
        ],
    },
    {
        "id": "k-archived", "agent": "codex", "cwd": RELEASE, "archived": True,
        "steps": [
            ("user", 3000, "给 Windows 安装包配上签名证书。"),
            ("reply", 2999, "证书配置写进了发布流程。", True),
        ],
    },
    {
        "id": "k-task-adapter", "agent": "claude-code", "cwd": ADAPTER_WORK,
        "steps": [
            ("user", 360, "整理适配器的待办。"),
            ("write", 359, "todo.md", "# 适配器待办\n\n- 流式读取\n"),
            ("reply", 358, "写在 todo.md。", True),
        ],
    },
    {
        "id": "k-task-layout", "agent": "codex", "cwd": LAYOUT_WORK,
        "steps": [
            ("user", 390, "看看布局的问题。"),
            ("reply", 389, "侧栏宽度不一致。", True),
        ],
    },
    {
        "id": "k-origin-catch", "agent": "claude-code", "cwd": ORIGIN_CATCH,
        "steps": [("user", 420, "catch 的 origin 是哪个仓库？"), ("reply", 419, "是 example/catch。", True)],
    },
    {
        "id": "k-origin-notes", "agent": "codex", "cwd": ORIGIN_NOTES,
        "steps": [("user", 450, "notes 的 origin 是哪个仓库？"), ("reply", 449, "是 notes 自己的仓库。", True)],
    },
    {
        "id": "k-scratchpad", "agent": "claude-code", "cwd": ADAPTER, "title": "临时截图",
        "steps": [
            ("user", 150, "刚才截的图在哪？"),
            # Claude Code's scratchpad depends on this machine's user: content.json has the server
            # put the pictures there and write its path for SCRATCHPAD.
            ("reply", 149, f"在 `{SCRATCHPAD}/home.png`；`{SCRATCHPAD}/broken.png` 那张没截完整。", True),
        ],
    },
]

# A conversation long enough that its first rows leave the mounted window; later replies repeat
# its first prompt's words.
LONG_PROMPT = "把读取改成流式，超过 50MB 的会话文件不要一次读进内存，先写个方案给我看。"
long_steps = [("user", 600, LONG_PROMPT), ("reply", 599, "先写方案。\n\n" + "现在一次读完整个文件。\n\n" * 6, True)]
for turn in range(1, 24):
    moment = 598 - turn * 4
    said = f"你说过：{LONG_PROMPT}\n\n" if turn % 6 == 0 else ""
    long_steps += [("user", moment, f"第 {turn} 轮：继续改，跑一下测试。"),
                   ("reply", moment - 1, f"{said}第 {turn} 轮改好了。\n\n" + "改动说明。\n\n" * 6, True)]
CONVERSATIONS.append({"id": "k-long", "agent": "claude-code", "cwd": LONG, "title": "长对话里的方案", "steps": long_steps})

# Many conversations whose prompt holds the same words, days before the others.
for n in range(52):
    minutes = 4000 + n * 3
    CONVERSATIONS.append({
        "id": f"k-search-{n}", "agent": "claude-code", "cwd": STREAMING,
        "steps": [("user", minutes, f"第 {n + 1} 次检查流式读取。"), ("reply", minutes - 1, "检查完了。", True)],
    })

# A conversation that repeats the turns of the design's streaming conversation (../design/generate.py,
# c10) twenty times, nine rows each, so its rows leave the mounted window both ways: two prompts, a
# command, a reply, an edit, a failed test run, an interim and a final reply.
WORKING = f"{HOME}/work/streaming-long"
WORKING_PROMPT = "长对话：把 Codex 适配器改成流式读取，超过 50MB 的会话文件不要一次读进内存，先写个方案给我看。"
working_steps = []
for turn in range(20):
    moment = 800 - turn * 9
    working_steps += [
        ("user", moment, WORKING_PROMPT),
        ("run", moment - 1, "sed -n '1,200p' codex.mjs test/codex.test.mjs test/codex-legacy.test.mjs", "import { readFileSync } from 'node:fs';\n", 0),
        ("reply", moment - 2, "现在 codex.mjs 用 readFileSync 一次读完整个 jsonl。方案：改成 readline 逐行读取，只解析 response_item 和 session_meta；旧格式继续一次性解析。", True),
        ("user", moment - 3, "方案可以，旧格式那段先不动，开始改吧，改完跑一下测试。"),
        ("edit", moment - 4, "codex.mjs", f"// 第 {turn} 轮\n", f"// 第 {turn + 1} 轮\n"),
        ("run", moment - 5, "npm test", "# tests 43\n# pass 41\n# fail 2\n", 1),
        ("reply", moment - 6, "正在把 readFileSync 换成 readline。41 个测试通过，2 个和旧格式有关的用例待确认，结果写进了测试报告。", False),
        ("reply", moment - 7, "正在把 readFileSync 换成逐行读取的 stream，先处理 response_item 事件……", True),
    ]
CONVERSATIONS.append({"id": "k-working", "agent": "claude-code", "cwd": WORKING, "title": "长对话：把 Codex 适配器改成流式读取", "steps": working_steps})


# Conversations the page navigates: a Codex conversation on a Git branch with an interim reply and
# a sub-agent Codex spawned, one with many sub-agents, Markdown with tables and footnotes, a
# working directory too long for the split view and a Claude Code conversation relayed from the
# archived Codex one. A sub-agent's thread is recorded as Codex records it: its own rollout whose
# session_meta names the conversation that spawned it and the nickname it gave the sub-agent.
NAVIGATION = f"{HOME}/work/navigation"
LONG_DIRECTORY = f"{HOME}/work/worktrees/desktop-acceptance/conversation-navigation"
CHILD_TASK = "运行 npm test 验证旧格式"
CHILD_RESULT = "41 个通过，2 个待确认。"
RELAY_CONTEXT = "# 接着这个对话继续\n\n用户：给 Windows 安装包配上签名证书。\n\nAgent：证书配置写进了发布流程。"
WIDE_TABLES = "\n".join([
    "| First column | Chromium and WebKit test coverage | Conversation reading position after scrolling | Final result |",
    "| --- | --- | --- | --- |",
    "| Desktop UI | Both browser engines passed | Message position stayed stable | Rightmost cell |",
    "",
    "| Check | Notes |",
    "| --- | --- |",
    "| Review | The conversation keeps its normal reading position as the desktop interface opens an archived record, follows a footnote, and returns focus to the original reference. |",
])
CONVERSATIONS += [
    {
        "id": "k-nav-parent", "agent": "codex", "cwd": NAVIGATION, "git_branch": "adapter-streaming",
        "steps": [
            ("user", 500, "把 Codex 会话文件的读取改成逐行流式，超过 50MB 的文件不要一次读进内存。"),
            ("run", 499, "sed -n '1,200p' codex.mjs", "import { readFileSync } from 'node:fs';\n", 0),
            ("reply", 498, "现在 codex.mjs 用 readFileSync 一次读完整个 jsonl，改成 readline 逐行读取。", True),
            ("user", 496, "可以，开始改吧，改完跑一下测试。"),
            ("edit", 495, "codex.mjs", "import { readFileSync } from 'node:fs';\n", "import { createReadStream } from 'node:fs';\nimport { createInterface } from 'node:readline';\n"),
            ("run", 494, "npm test", "# tests 43\n# pass 41\n# fail 2\n", 1),
            ("reply", 493, "正在把 readFileSync 换成 readline。", False),
            ("reply", 492, "41 个测试通过，2 个和旧格式有关的用例待确认。", True),
        ],
    },
    {
        "id": "k-nav-child", "agent": "codex", "cwd": NAVIGATION, "git_branch": "adapter-streaming",
        "spawned_by": "k-nav-parent", "nickname": "流式读取测试结果",
        "steps": [("user", 494.5, CHILD_TASK), ("reply", 494.2, CHILD_RESULT, True)],
    },
    {
        "id": "k-nav-many", "agent": "codex", "cwd": NAVIGATION, "git_branch": "adapter-streaming",
        "steps": [
            ("user", 530, "把旧格式的 28 个样本分给子 agent，各自跑一遍流式读取的测试。"),
            ("reply", 520, "28 个样本都跑完了。", True),
        ],
    },
]
CONVERSATIONS += [
    {
        "id": f"k-nav-many-{n}", "agent": "codex", "cwd": NAVIGATION, "git_branch": "adapter-streaming",
        "spawned_by": "k-nav-many", "nickname": f"流式读取测试结果 {n}",
        "steps": [("user", 529, f"{CHILD_TASK}，样本 {n}"), ("reply", 528, CHILD_RESULT, True)],
    }
    for n in range(1, 29)
]
CONVERSATIONS += [
    {
        "id": "k-nav-markdown", "agent": "claude-code", "cwd": NAVIGATION, "title": "整理 PR 和测试结果",
        "steps": [
            ("user", 560, "把 PR 和测试结果整理一下[^1]\n\n[^1]: Codex 适配器流式读取方案。"),
            ("reply", 559, "\n".join([
                "已开 [PR #72 · 让会话浏览保持稳定][pr]，**可以 review**。[^1]",
                "",
                "| 检查 | 结果 |",
                "| --- | --- |",
                "| 桌面 UI 单测 | 通过 |",
                "",
                "[pr]: https://github.com/example/catch/pull/72",
                "[^1]: Chromium 和 WebKit 端到端测试通过。",
            ]), True),
            ("user", 558, "再用英文列一张宽表。"),
            ("reply", 557, WIDE_TABLES, True),
        ],
    },
    {
        "id": "k-nav-directory", "agent": "claude-code", "cwd": LONG_DIRECTORY, "title": "很长的工作目录",
        "steps": [("user", 570, "看看这个工作树的状态。"), ("reply", 569, "工作树是干净的。", True)],
    },
    {
        # Continued from the archived Codex conversation: Catch's handoff marker opens the prompt.
        "id": "k-nav-relay", "agent": "claude-code", "cwd": NAVIGATION, "title": "接着配签名证书",
        "relay_from": "k-archived",
        "steps": [("user", 580, "@RELAY@"), ("reply", 579, "接着检查签名证书的配置。", True)],
    },
]
# A prompt with a code block, which 我的提示词 highlights; days before the others.
CODE_PROMPT = f"按这段改成流式读取，旧格式先不动：\n\n```js\n{STREAMED}```"
CONVERSATIONS.append({
    "id": "k-code-prompt", "agent": "claude-code", "cwd": ADAPTER, "title": "按代码改成流式读取",
    "steps": [("user", 6000, CODE_PROMPT), ("reply", 5999, "改好了。", True)],
})


def thread_of(conversation_id):
    """The id Codex gave a conversation's thread."""
    conversation = next(each for each in CONVERSATIONS if each["id"] == conversation_id)
    return design.codex_session(conversation)[1][0]["payload"]["id"]


def relay_prompt(conversation_id, instruction):
    """A handoff's first message, as catch_source::relay::wrap writes it."""
    origin = {"agent": "codex", "session_id": thread_of(conversation_id), "context": len(RELAY_CONTEXT.encode())}
    marker = json.dumps(origin, ensure_ascii=False, separators=(",", ":"))
    return f"<!-- catch-relay:v2 {marker} -->\n{RELAY_CONTEXT}\n\n{instruction}"


def spans(conversation):
    """One span from the first step to the last; the steps are close enough to need no reads."""
    times = [step[1] for step in conversation["steps"]]
    return [(max(times), min(times))]


def picture_step(conversation, template, result_template, step, sid):
    """Records of reading two pictures in parallel calls, the second result first."""
    moment = design.at(step[1])
    calls, results = [], []
    for index, path in enumerate(step[2]):
        tool_id = "toolu_" + design.ident(sid, "picture", index).replace("-", "")[:24]
        calls.append({"caller": {"type": "direct"}, "id": tool_id, "input": {"file_path": f"{conversation['cwd']}/{path}"}, "name": "Read", "type": "tool_use"})
        results.append((tool_id, path, HOME_PNG if index == 0 else CONVERSATION_PNG))
    call = copy.deepcopy(template)
    call["message"]["content"] = calls
    call["wireToolInputs"] = {each["id"]: each["input"] for each in calls}
    call["timestamp"] = design.iso(moment - timedelta(seconds=20))
    call["uuid"] = design.ident(sid, "pictures", "call")
    out = [call]
    parent = call["uuid"]
    for tool_id, path, data in reversed(results):
        result = copy.deepcopy(result_template)
        result.update({"timestamp": design.iso(moment), "uuid": design.ident(sid, "pictures", tool_id),
                       "parentUuid": parent, "sourceToolAssistantUUID": call["uuid"]})
        result["message"]["content"] = [{"content": [image_block(data)], "tool_use_id": tool_id, "type": "tool_result"}]
        result["toolUseResult"] = {"type": "image", "file": {"base64": "", "type": "image/png", "originalSize": len(data)}}
        out.append(result)
        parent = result["uuid"]
    return out


def claude(conversation):
    """The design's Claude Code session, with this fixture's images, parallel reads and relays."""
    steps = []
    for step in conversation["steps"]:
        if step[2] == "@RELAY@":
            steps.append(("user", step[1], relay_prompt(conversation["relay_from"], "签名证书配好之后接着检查发布流程。")))
        elif step[0] == "image":
            steps.append(("user", step[1], step[2] or "@IMAGE@"))
        elif step[0] == "pictures":
            steps.append(("read", step[1], step[2][0], "@PICTURES@"))
        else:
            steps.append(step)
    path, records = design.claude_session({**conversation, "steps": steps})
    sid = design.ident(conversation["id"])
    images = {step[2] or "@IMAGE@" for step in conversation["steps"] if step[0] == "image"}
    pictures = next((step for step in conversation["steps"] if step[0] == "pictures"), None)
    out = []
    skip = set()
    for index, record in enumerate(records):
        if index in skip:
            continue
        content = record.get("message", {}).get("content")
        if isinstance(content, list) and content and content[0].get("type") == "text" and record["message"]["role"] == "user" and content[0]["text"] in images:
            text = content[0]["text"]
            record["message"]["content"] = ([] if text == "@IMAGE@" else [content[0]]) + [image_block(SCREENSHOT)]
        if pictures and isinstance(content, list) and content and content[0].get("type") == "tool_use" and content[0]["input"].get("file_path", "").endswith(pictures[2][0]):
            out.extend(picture_step(conversation, record, records[index + 1], pictures, sid))
            skip.add(index + 1)
            continue
        if record.get("type") == "last-prompt" and record.get("lastPrompt") == "@IMAGE@":
            record["lastPrompt"] = ""
        out.append(record)
    return path, out


def codex(conversation):
    path, records = design.codex_session(conversation)
    meta = records[0]["payload"]
    if "git_branch" in conversation:
        commit = hashlib.sha1(conversation["id"].encode()).hexdigest()
        meta["git"] = {"branch": conversation["git_branch"], "commit_hash": commit}
    if "spawned_by" in conversation:
        parent, nickname = thread_of(conversation["spawned_by"]), conversation["nickname"]
        spawn = {"agent_nickname": nickname, "agent_role": "default", "depth": 1, "parent_thread_id": parent}
        meta.update({"agent_nickname": nickname, "agent_role": "default", "session_id": parent,
                     "source": {"subagent": {"thread_spawn": spawn}}, "thread_source": "subagent"})
    if conversation.get("archived"):
        path = OUT / ".codex/archived_sessions" / path.name
    return path, records


def project_files():
    files = {
        f"{ADAPTER}/codex.mjs": CODEX_MJS,
        f"{ADAPTER}/v1.2-notes.md": "# v1.2\n\n流式读取。\n",
        f"{EMPTY}/codex.mjs": "",
        f"{MIXED}/codex.mjs": MIXED_TEXT,
    }
    # What the conversations wrote is on disk at its last version, as the design's projects hold it.
    for conversation in CONVERSATIONS:
        for step in conversation["steps"]:
            if step[0] == "write":
                files.setdefault(design.absolute(conversation["cwd"], step[2]), step[3])
    for project in {conversation["cwd"] for conversation in CONVERSATIONS}:
        files[f"{project}/package.json"] = json.dumps({"name": project.rsplit("/", 1)[-1], "private": True}) + "\n"
    binary = {
        f"{ADAPTER}/1.2.3-linux.tar.gz": b"\x1f\x8b\x08\x00" + bytes(28),
        f"{GALLERY}/design/home.png": HOME_PNG,
        f"{GALLERY}/design/all-projects-conversation.png": CONVERSATION_PNG,
    }
    return files, binary


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    for conversation in CONVERSATIONS:
        design.SPANS[conversation["id"]] = spans(conversation)
    for conversation in CONVERSATIONS:
        path, records = (claude if conversation["agent"] == "claude-code" else codex)(conversation)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n" for record in records))
    # The pictures the server puts in the scratchpad (`temporary_images` in content.json): a
    # Retina-sized screenshot, and one cut short, which the engine reports damaged.
    pictures = ROOT / "scratchpad"
    pictures.mkdir(exist_ok=True)
    shot = design.png(2560, 1600, (24, 24, 28))
    (pictures / "home.png").write_bytes(shot)
    (pictures / "broken.png").write_bytes(shot[:64])
    files, binary = project_files()
    for path, data in {**{path: text.encode() for path, text in files.items()}, **binary}.items():
        target = OUT / path.removeprefix(HOME + "/")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


if __name__ == "__main__":
    main()

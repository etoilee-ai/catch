# Codex 适配器流式读取方案

## 问题

超过 50MB 的会话文件现在用 readFileSync 一次读进内存，内存会涨到 400MB 左右。

## 方案

改成 readline 逐行读取，只解析 response_item 和 session_meta 两类事件，其余跳过。

## 兼容

旧格式（没有 type 字段的）继续走一次性解析，两套逻辑互不影响。

## 代码

```js
const stream = createReadStream(path);
const lines = createInterface({ input: stream });
for await (const line of lines) {
  parseLine(line);
}
```

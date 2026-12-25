---
id: code_block_protocol
title: 程序代码标注规范
description: 显式用 :code 标注可编辑运行代码，非代码文本保持只读
scope: chat
version: 1.0.0
locked: true
alwaysOn: false
requiresCardMode: false
triggers: @code_block_protocol,代码,程序,脚本,c++,cpp,python,java,go,rust,sql,bash,shell,实现,算法,函数,类,编程,源码,示例
deepTriggers: @code_block_protocol,代码,程序,脚本,c++,cpp,python,java,go,rust,sql,bash,shell,实现,算法
---
- 可供用户在沙箱内编辑或运行的程序代码，围栏语言必须附加 `:code` 后缀（如 ```` ```cpp:code ````、```` ```python:code ````、```` ```java:code ````、```` ```js:code ````、```` ```sql:code ````）；网页卡片与页面沿用 `html:card` / `html:page`。
- 纯文本、终端输出、目录树、日志、报错摘录或示例说明严禁附加 `:code`，统一使用 `text`、`output`、`log`、`markdown` 等只读标签。

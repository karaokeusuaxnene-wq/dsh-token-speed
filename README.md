# dsh-token-speed

实时显示模型 **token 输出速度（tok/s）** 的可拖动胶囊。挂在 DSH Web 的顶栏浮层上，默认停在右上空白区，可以拖到任意位置并记住。

> 状态栏里那一颗会跟着模型一起跳数字的小胶囊，就是这个。

## 它解决什么

DSH 自带的统计只在**整步结束**后给你一个平均速度。想知道"现在这一秒到底吐得多快"、"是不是卡住了"，得有个实时的读数。

## 怎么数（重要）

token 数有两种来源，胶囊会自动挑更好的那个：

| 情况 | 数字来源 | 显示形态 |
|---|---|---|
| 装了 [`dsh-live-token-stats`](https://github.com/better-er/dsh-live-token-stats) | 它在主机侧拦流，用 **DeepSeek 官方 BPE 词表**把文本真的切成 token 并计数 | 数字前**没有** `~`，是数出来的 |
| 没装 / 没响应 | 本插件按字符估算（ASCII 1/4 + 中日韩 0.6 tok/字，用上一步的官方结算值在线校准） | 数字前**带** `~`，是估的 |

鼠标悬停在胶囊上会写明当前用的是哪个源。

也就是说：**单独安装时它是估算；和 `dsh-live-token-stats` 一起装才是精确值。** 这是刻意设计——不把 7 MB 的词表塞进每个插件里。

## 交互

| 操作 | 效果 |
|---|---|
| 拖动 | 移动位置，松手记住（localStorage，重启后还在） |
| 单击 | 切换「近 1 秒实时速率」↔「本步至今均速」（均速模式数字右上角有 `均`） |
| 双击 | 回到默认位置（右上角空白区） |

胶囊上还会显示本步已输出多少 token；正在输出时描边转绿。

## 安装

```powershell
dsh plugin --profile desktop add github:karaokeusuaxnene-wq/dsh-token-speed
```

或本地目录：

```powershell
dsh plugin --profile desktop add E:\path\to\dsh-token-speed
```

装完**重启一次 DSH**（客户端插件在启动时打包）。

## 卸载

```powershell
dsh plugin --profile desktop remove dsh-token-speed
```

## 已知限制

- 浏览器侧拿不到逐 token 的官方计数，所以**没有同伴插件时只能是估算**；中英混排时估算误差可以到 ±10%。
- 工具调用的 token 官方会把消息模板和调用 id 也算进去，任何本地估算都会**略低于**官方数字。
- 只注册 `shell.overlay` 一个浮层，不改 DSH 源码，不拦任何请求。

## 许可

MIT

# Fork graph

One plugin, three contributions, all browser-side except the fork itself.

## What it does

- **Band** (`conversation.hero.frame`, hoc): a pinned mind map above the transcript.
  The root sits in the left column, each fork in the next column, and parent→child
  connections are cubic bezier curves in an SVG layer behind the pills. Leaves take
  consecutive rows and a parent sits at the midpoint of its children. Clicking a pill
  opens that Session.
- **Selection bubble** (`conversation.chat.text-interaction`, key `quote`, priority
  -1): the shipped Quote action plus a Fork row.
- **Anchor link** (`conversation.user.text.node`, key `forkAnchor` plus a
  `uiConversation.userText` rule): user-message text matching a fork title renders as
  a link that opens that child.
- **Draft pickup** (`conversation.composer.dock`, headless list entry): fills the
  child composer with the selected text after a fork.

## Where the graph lives

In the Host, not the browser. Forking calls `ctx.sessions.fork({ origin: 'side' })`,
so the Host records `parentSession` on the child; the child's durable title is the
selected text. The band rebuilds the tree from `SessionSummary.parentId` over
side-origin sessions, and the anchor rule indexes those titles.

That makes the graph survive reload, restart, and another device on the same Harness,
with no model call and no repository change. Only the pending draft is
`localStorage` (transient browser state).

## Limits

- `origin: 'side'` sessions are filtered out of the sidebar tree by `ui-workspace`,
  so fork children appear only in this band.
- Any other feature that creates side children (the experimental side-chat) would
  share this tree; titles are the only discriminator.
- The anchor rule sees user-message text only and has no Session identity, so the same
  text in another Session links to the same child. Assistant replies have no
  per-range hook.
- Forks created before this version lived in `localStorage` and were not migrated.
- The Quote row re-implements the shipped action because a keyed cell has exactly one
  occupant; keep it in sync if the shipped activation or insertion behavior changes.

## 中文

分叉图**存在 Host 侧**，不在浏览器里：分叉用 `ctx.sessions.fork({ origin: 'side' })`，
Host 会在子会话上记录 `parentSession`，子会话的 durable 标题就是选中文本。横条从
`SessionSummary.parentId` 重建这棵树，锚点规则用这些标题建索引。

所以图能跨刷新、跨重启、跨设备（同一个 Harness），零模型调用、不改仓库。
只有"待填入子会话的草稿"用 `localStorage`（瞬时状态）。

已知限制：`origin: 'side'` 的会话会被 `ui-workspace` 从侧栏过滤掉，分叉节点只在本横条里出现；
实验性的 side-chat 若也创建 side 子会话，会和本树混在一起（只能靠标题区分）；
锚点规则拿不到 sessionId，同文案会在别的会话误连；本版本之前建的分叉存在 localStorage，未迁移。

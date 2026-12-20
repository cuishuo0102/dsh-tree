# Fork graph

Fork a conversation from selected text and see all its branches as a mind map.

![Fork graph above a conversation](https://raw.githubusercontent.com/cuishuo0102/dsh-tree/main/docs/preview.webp)

## What it does

**Fork from selected text.** Select text in a conversation and choose **Fork** in the
bubble that appears. A new session opens with:

- the selected text as its title,
- the same text prefilled in its input box, ready to continue,
- and a link back in the original conversation: the text you forked from turns into a
  link that jumps to the fork.

**See the tree.** A mind map stays pinned above the conversation. The current session
is the root, every fork made with this plugin is a node, and clicking a node opens that
session. The current node is highlighted.

**Shape the view.**

- Hover a node to reveal the collapse button at its right edge; it folds or unfolds
  that node's descendants.
- Drag the bottom edge of the map to change its height; the map scrolls when it does
  not fit.
- Drag the map background with the left mouse button to pan it.
- The map keeps its scroll position when you jump between sessions.

**Archived sessions** are hidden from the map. Forked sessions appear in the sidebar
like any other conversation, and the map follows the same titles you see there.

## Options

| Option | Default | Effect |
|---|---|---|
| `showCount` | off | Show how many descendants a collapsed node hides |

## 中文

**用选中的文本分叉。** 在对话里选中一段文本，点气泡里的 **分叉**，会新建一个会话：
标题就是选中的文本，输入框里已经预填了同一段文本，可以接着写；原对话里被选中的文字
会变成一个链接，点击即可跳到分叉出来的会话。

**用导图看分支。** 对话上方固定显示一棵思维导图：当前会话是根节点，用本插件分叉出来
的会话是子节点；点击节点即可切换会话，当前节点高亮显示。

**调整视图。**

- 鼠标移到节点上，右侧会出现折叠按钮，点击可收起或展开它的子节点；
- 拖动导图底边可以调整高度，内容放不下时导图会自动滚动；
- 在导图空白处按住鼠标左键拖动可以平移；
- 点击节点切换会话时，导图会保持当前的滚动位置。

**归档的会话**会从导图中隐藏。分叉出来的会话和普通会话一样出现在侧栏里。

**选项**：`showCount`（默认关闭）——折叠节点上显示被隐藏的后代数量。

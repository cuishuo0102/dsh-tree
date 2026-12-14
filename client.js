window.__ModuleLoader__.load({
  id: '@local/fork-graph',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'forkGraph'

    // Draft text a child Session's composer should pick up on its next mount.
    // It is transient browser state: losing it costs a retype, nothing durable.
    const PENDING_KEY = 'dsh.fork-graph.draft.v1'
    const takePendingDraft = (sessionId) => {
      try {
        const raw = window.localStorage.getItem(PENDING_KEY)
        if (raw === null) return null
        const all = JSON.parse(raw)
        if (all === null || typeof all !== 'object' || !(sessionId in all)) return null
        const text = all[sessionId]
        delete all[sessionId]
        window.localStorage.setItem(PENDING_KEY, JSON.stringify(all))
        return typeof text === 'string' && text.trim() !== '' ? text : null
      } catch {
        return null
      }
    }
    const stashPendingDraft = (sessionId, text) => {
      try {
        const raw = window.localStorage.getItem(PENDING_KEY)
        const parsed = raw === null ? {} : JSON.parse(raw)
        const all = parsed !== null && typeof parsed === 'object' ? parsed : {}
        all[sessionId] = text
        window.localStorage.setItem(PENDING_KEY, JSON.stringify(all))
      } catch {
        // No storage: the fork still opens, only the prefilled draft is lost.
      }
    }
    // Stage trace for the fork action: localStorage is the only channel this
    // client plugin can leave for a later look, so a stalled guard is visible
    // in the band instead of only in a console nobody opens.
    const TRACE_KEY = 'dsh.fork-graph.trace.v1'
    const writeTrace = (stage, detail, session) => {
      try {
        window.localStorage.setItem(TRACE_KEY, JSON.stringify({
          stage, detail: String(detail ?? '').slice(0, 120), session: String(session ?? ''), at: Date.now(),
        }))
      } catch { /* storage unavailable */ }
    }
    const readTrace = () => {
      try {
        const raw = window.localStorage.getItem(TRACE_KEY)
        const trace = raw === null ? null : JSON.parse(raw)
        if (trace === null || typeof trace !== 'object') return null
        return Date.now() - (typeof trace.at === 'number' ? trace.at : 0) < 600000 ? trace : null
      } catch {
        return null
      }
    }

    /** Stable short key of a Session id, ignoring the `session-` prefix. */
    const idKey = (id) => String(id).replace(/^session-/iu, '').slice(0, 8)

    /**
     * One-line anchor text derived from the selected text.
     * @param text - the captured selection.
     * @returns the title text before the parent marker.
     */
    const titleFrom = (text) => {
      const line = String(text).replace(/\s+/gu, ' ').trim()
      if (line === '') return 'Fork'
      return line.length > 40 ? `${line.slice(0, 40)}…` : line
    }

    // The durable edge on runtimes whose fork request has no `origin` field
    // (0.2.2): the child title carries the parent's short id. The Host keeps at
    // most `maxTitleBytes` (80 in the shipped profile), so the title is capped
    // here by bytes and a truncated marker is still matched by its prefix.
    const TITLE_BYTES = 80
    const MARKER = / · ↳([0-9a-z]{2,8})$/iu
    /** Longest prefix within a UTF-8 byte budget. */
    const truncateUtf8 = (text, maxBytes) => {
      let used = 0
      let out = ''
      for (const character of text) {
        const bytes = new TextEncoder().encode(character).length
        if (used + bytes > maxBytes) break
        used += bytes
        out += character
      }
      return out
    }
    const titleFor = (anchor, parentId) => {
      const marker = ` · ↳${idKey(parentId)}`
      const budget = TITLE_BYTES - new TextEncoder().encode(marker).length
      const head = truncateUtf8(anchor, Math.max(budget, 8)).trim()
      return `${head === '' ? 'Fork' : head}${marker}`
    }
    const parseTitle = (title) => {
      if (typeof title !== 'string') return { anchor: '', parentShort: null }
      const match = title.match(MARKER)
      if (match === null) return { anchor: title.trim(), parentShort: null }
      return { anchor: title.slice(0, match.index).trim(), parentShort: match[1].toLowerCase() }
    }
    /** Resolve a marker prefix: exact key first, then a unique prefix. */
    const resolveShort = (byId, short) => {
      const ids = Object.keys(byId)
      const exact = ids.find(id => idKey(id).toLowerCase() === short)
      if (exact !== undefined) return exact
      const prefixed = ids.filter(id => idKey(id).toLowerCase().startsWith(short))
      return prefixed.length === 1 ? prefixed[0] : null
    }
    const parentOfSummary = (byId, id) => {
      const summary = byId[id]
      if (summary === undefined) return null
      const parsed = parseTitle(summary.title)
      if (summary.parentId !== undefined) return summary.parentId
      return parsed.parentShort === null ? null : resolveShort(byId, parsed.parentShort)
    }

    // Bumped on every behavior change so a stale client module is identifiable.
    const BUILD = 'b8'

    // Layout constants; the node box mirrors them in CSS.
    const MAP = { nodeWidth: 168, nodeHeight: 24, rowStep: 30, colStep: 196 }

    // Anchor text to child Session, rebuilt from the Host session list.
    let anchorIndex = new Map()
    let refreshAnchorRule = () => {}

    const forkAnchorRule = {
      id: 'forkAnchor',
      order: 5,
      match(text, from) {
        let best = null
        for (const [anchor, target] of anchorIndex) {
          const index = text.indexOf(anchor, from)
          if (index < 0) continue
          if (best === null || index < best.index
            || (index === best.index && anchor.length > best.text.length)) {
            best = { index, text: anchor, target }
          }
        }
        if (best === null) return undefined
        return {
          id: 'forkAnchor',
          start: best.index,
          end: best.index + best.text.length,
          data: { target: best.target, text: best.text },
        }
      },
    }

    /**
     * Forks form the tree. A fork writes the parent's short id into its title,
     * so the graph survives reload, restart, and another device on a runtime
     * whose fork request does not accept `origin`. A Host-recorded `parentId`
     * wins when the runtime does record it.
     * @param byId - Session summaries keyed by id.
     * @param sessionId - Session currently shown by this frame.
     * @returns the root and parent→children adjacency, or null without any fork.
     */
    const treeOf = (byId, sessionId, hidden) => {
      // Two recording modes feed one tree: a title marker (0.2.2, where the
      // fork request has no `origin`) and the Host's `parentSession` (0.2.3+).
      const hasEdge = (id) => {
        const summary = byId[id]
        if (summary === undefined) return false
        if (parseTitle(summary.title).parentShort !== null) return true
        return summary.origin === 'side' && summary.parentId !== undefined
      }
      // An archived Session leaves the graph; its visible children move up to
      // the nearest visible ancestor instead of disappearing with it.
      const visibleParentOf = (id) => {
        let cursor = parentOfSummary(byId, id)
        const seen = new Set([id])
        while (cursor !== null && hidden.has(cursor)) {
          if (seen.has(cursor)) return null
          seen.add(cursor)
          cursor = parentOfSummary(byId, cursor)
        }
        return cursor
      }
      const rootOf = (id) => {
        let root = id
        let cursor = id
        const seen = new Set([id])
        while (true) {
          const parent = parentOfSummary(byId, cursor)
          if (parent === null || byId[parent] === undefined || seen.has(parent)) break
          seen.add(parent)
          if (!hidden.has(parent)) root = parent
          cursor = parent
        }
        return root
      }
      const rootId = rootOf(sessionId)
      const children = new Map()
      const visited = new Set([rootId])
      const visit = (parentId) => {
        for (const id of Object.keys(byId)) {
          if (visited.has(id) || !hasEdge(id) || hidden.has(id)) continue
          if (visibleParentOf(id) !== parentId) continue
          visited.add(id)
          const siblings = children.get(parentId) ?? []
          siblings.push({ child: id, anchor: parseTitle(byId[id]?.title).anchor })
          children.set(parentId, siblings)
          visit(id)
        }
      }
      visit(rootId)
      if (children.size > 0) return { rootId, children }
      // A fork whose parent is missing from the list still names a root: itself.
      return parseTitle(byId[sessionId]?.title).parentShort === null ? null : { rootId: sessionId, children }
    }

    /** Tidy left-to-right mind map: one column per depth, leaves on consecutive rows. */
    const layoutGraph = (graph) => {
      const placed = new Map()
      const order = []
      let row = 0
      const place = (id, depth) => {
        const children = graph.children.get(id) ?? []
        let y
        if (children.length === 0) {
          y = row * MAP.rowStep
          row += 1
        } else {
          const ys = children.map(child => place(child.child, depth + 1))
          y = (ys[0] + ys[ys.length - 1]) / 2
        }
        const node = { id, depth, x: depth * MAP.colStep, y }
        placed.set(id, node)
        order.push(node)
        return y
      }
      place(graph.rootId, 0)
      const edges = []
      for (const [parentId, children] of graph.children) {
        const parent = placed.get(parentId)
        if (parent === undefined) continue
        for (const child of children) {
          const placedChild = placed.get(child.child)
          if (placedChild === undefined) continue
          placedChild.anchor = child.anchor
          const x1 = parent.x + MAP.nodeWidth
          const y1 = parent.y + MAP.nodeHeight / 2
          const x2 = placedChild.x
          const y2 = placedChild.y + MAP.nodeHeight / 2
          const mid = (x1 + x2) / 2
          edges.push({
            id: `${parentId}>${child.child}`,
            d: `M ${x1} ${y1} C ${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`,
          })
        }
      }
      const width = order.reduce((max, node) => Math.max(max, node.depth), 0) * MAP.colStep + MAP.nodeWidth
      const height = order.reduce((max, node) => Math.max(max, node.y), 0) + MAP.nodeHeight
      return { nodes: order, edges, width, height }
    }

    const STYLE = [
      '.fork-graph-bar{display:flex;flex-direction:column;align-items:flex-start;gap:4px;'
        + 'flex:0 0 auto;max-height:40vh;max-width:100%;overflow:auto;padding:8px 16px;'
        + 'font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary)}',
      '.fork-graph-label{color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.fork-graph-map{position:relative;flex:0 0 auto;width:var(--map-w);height:var(--map-h)}',
      '.fork-graph-edges{position:absolute;left:0;top:0;overflow:visible}',
      '.fork-graph-edges path{fill:none;stroke:var(--dsw-alias-border-l3);stroke-width:1}',
      '.fork-graph-node{position:absolute;left:var(--map-x);top:var(--map-y);'
        + 'width:168px;height:24px;box-sizing:border-box;display:block;line-height:22px;'
        + 'padding:0 10px;border-radius:999px;corner-shape:round;text-align:left;'
        + 'border:0.5px solid var(--dsw-alias-border-l3);background:transparent;'
        + 'color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);cursor:pointer;'
        + 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.fork-graph-node[data-active]{background:var(--dsw-alias-appearance-selected-fill);'
        + 'border-color:var(--dsw-alias-border-selected);font-weight:500}',
      '@media (hover:hover){.fork-graph-node:hover{background:var(--dsw-alias-interactive-bg-hover)}'
        + '.fork-graph-node[data-active]:hover{background:var(--dsw-alias-appearance-selected-fill)}}',
      '.fork-graph-trace{color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xs-13);'
        + 'padding:4px 16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.fork-graph-menu{display:flex;gap:4px;align-items:center}',
      '.fork-graph-action{padding:5px 10px;border:none;border-radius:999px;'
        + 'corner-shape:round;background:var(--dsw-alias-button-floating-fill);'
        + '--dsw-elevation-stroke-color:var(--dsw-alias-border-l3);'
        + 'box-shadow:var(--dsw-elevation-panel);color:var(--dsw-alias-label-primary);'
        + 'font:var(--dsw-font-xs-13);cursor:pointer}',
      '.fork-graph-action:focus-visible{background:var(--dsw-alias-button-floating-hover)}',
      '@media (hover:hover){.fork-graph-action:hover{background:var(--dsw-alias-button-floating-hover)}}',
    ].join('')

    const ANCHOR_STYLE = [
      '.fork-graph-anchor{color:var(--dsw-alias-link);font-weight:500;text-decoration:none;cursor:pointer}',
      '.fork-graph-anchor:focus-visible{outline:2px solid var(--dsw-alias-link);outline-offset:2px;border-radius:3px}',
      '@media (hover:hover){.fork-graph-anchor:hover{text-decoration:underline;text-decoration-style:dotted;'
        + 'text-underline-offset:3px}}',
    ].join('')

    /**
     * Pinned mind map above the transcript, built from the Host session list.
     * @param props - the frame owner props, injected callbacks, and the wrapped scroll body.
     */
    function ForkGraphBand(props) {
      const byId = props.useSessions(snapshot => snapshot.byId) ?? {}
      // Archived Sessions leave the sidebar; they leave the graph with it.
      const archived = props.useWorkspaces(snapshot => snapshot.archivedSessionIds) ?? []
      const [probe, setProbe] = React.useState(null)
      const [sessionId, setSessionId] = React.useState(null)
      // The <style> element is a real node in the conversation body, so it
      // carries no layout box while still naming the Session this frame shows.
      // The body can switch Session in place, so the marking attribute is
      // observed instead of read once at mount.
      React.useEffect(() => {
        if (probe === null) return undefined
        const host = probe.closest?.('[data-conversation-session]') ?? null
        if (host === null) return undefined
        const update = () => { setSessionId(host.getAttribute('data-conversation-session')) }
        update()
        const observer = new MutationObserver(update)
        observer.observe(host, { attributes: true, attributeFilter: ['data-conversation-session'] })
        return () => { observer.disconnect() }
      }, [probe])
      const label = (id) => {
        const summary = byId[id]
        const anchor = parseTitle(summary?.title).anchor
        if (anchor !== '') return anchor
        const fallback = typeof summary?.displayTitle === 'string' ? summary.displayTitle.trim() : ''
        return fallback !== '' ? fallback : idKey(id)
      }
      const graph = sessionId === null ? null : treeOf(byId, sessionId, new Set(archived))
      const layout = graph === null ? null : layoutGraph(graph)
      const pending = readTrace()
      const own = pending !== null && pending.session === sessionId ? pending : null
      // A failure stays visible even when the Session has a tree, so a rejected
      // fork never looks like a dead button.
      const failed = own !== null && own.stage !== 'renamed' && own.stage !== 'forked'
      const trace = own !== null && (layout === null || failed) ? own : null
      // A fork that renders no tree reports what the client actually sees, so a
      // stale module or a missing Session row is identifiable from the page.
      const selfSummary = sessionId === null ? undefined : byId[sessionId]
      const isFork = selfSummary !== undefined
        && (parseTitle(selfSummary.title).parentShort !== null
          || (selfSummary.origin === 'side' && selfSummary.parentId !== undefined))
      let diagnostic = null
      if (layout === null && sessionId !== null && (trace !== null || isFork)) {
        let marked = 0
        for (const summary of Object.values(byId)) {
          if (parseTitle(summary.title).parentShort !== null) marked += 1
        }
        diagnostic = `fork-graph[${BUILD}] list=${Object.keys(byId).length} marked=${marked}`
          + ` self=${idKey(sessionId)} known=${byId[sessionId] === undefined ? 'no' : 'yes'}`
          + (trace === null ? '' : ` | ${trace.stage} ${trace.detail}`)
      }
      return h(React.Fragment, null,
        h('style', { key: 'style', ref: setProbe }, STYLE),
        diagnostic === null ? null : h('div', { key: 'trace', className: 'fork-graph-trace' }, diagnostic),
        layout === null ? null : h('div', { key: 'bar', className: 'fork-graph-bar' },
          h('span', { key: 'label', className: 'fork-graph-label' }, props.t('label')),
          h('div', {
            key: 'map',
            className: 'fork-graph-map',
            style: { '--map-w': `${layout.width}px`, '--map-h': `${layout.height}px` },
          },
            h('svg', {
              key: 'edges',
              className: 'fork-graph-edges',
              width: layout.width,
              height: layout.height,
              'aria-hidden': 'true',
            }, layout.edges.map(edge => h('path', { key: edge.id, d: edge.d }))),
            layout.nodes.map(node => h('button', {
              key: node.id,
              type: 'button',
              className: 'fork-graph-node',
              'data-active': sessionId === node.id ? '' : undefined,
              style: { '--map-x': `${node.x}px`, '--map-y': `${node.y}px` },
              title: [label(node.id), node.id, typeof node.anchor === 'string' ? node.anchor : '']
                .filter(part => part !== '').join(' — '),
              onClick: () => { props.open(node.id) },
            }, node.depth === 0
              ? `${props.t('root')} · ${label(node.id)}`
              : label(node.id))))),
        props.children)
    }

    /**
     * Bubble over a conversation text selection: Quote plus Fork.
     * @param props - the keyed surface props and this plugin's injected callbacks.
     */
    function SelectionMenu(props) {
      const { dismiss, readText, clearSelection, inputActions, useSession, t } = props
      const enabled = useSession(s => !s.removed
        && (s.subagent === null || s.subagent.address.mode === 'continuable'))
      React.useEffect(() => {
        if (!enabled) dismiss()
      }, [enabled, dismiss])
      if (!enabled) return null
      return h(React.Fragment, null,
        h('style', { key: 'style' }, STYLE),
        h('div', { key: 'menu', className: 'fork-graph-menu' },
          h('button', {
            key: 'quote',
            type: 'button',
            className: 'fork-graph-action',
            onClick: () => {
              const text = readText()
              if (text === null) { dismiss(); return }
              if (!inputActions.insertQuote(text)) return
              clearSelection()
              dismiss()
            },
          }, t('quote')),
          h('button', {
            key: 'fork',
            type: 'button',
            className: 'fork-graph-action',
            onClick: () => {
              const text = readText()
              clearSelection()
              dismiss()
              props.forkSelection(text ?? '')
            },
          }, t('fork'))))
    }

    /**
     * Inline anchor for user-message text that matches a fork title.
     * @param props - the text node, the owner's `interactive` flag, and the injected opener.
     */
    function ForkAnchorLink(props) {
      const { node, interactive } = props
      const label = typeof node?.data?.text === 'string' ? node.data.text : ''
      const target = typeof node?.data?.target === 'string' ? node.data.target : null
      if (interactive === false || target === null) return h(React.Fragment, null, label)
      const activate = (event) => {
        event.preventDefault()
        props.open(target)
      }
      return h(React.Fragment, null,
        h('style', { key: 'style' }, ANCHOR_STYLE),
        h('span', {
          key: 'anchor',
          className: 'fork-graph-anchor',
          role: 'link',
          tabIndex: 0,
          title: target,
          onClick: activate,
          onKeyDown: (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            activate(event)
          },
        }, label))
    }

    /**
     * Headless composer-dock entry: fills the draft a fork left for this Session.
     * @param props - the Session id and the owning composer's input actions.
     */
    function DraftPickup({ sessionId, inputActions }) {
      React.useEffect(() => {
        const text = takePendingDraft(sessionId)
        if (text === null) return undefined
        inputActions.setDraft(text)
        // The editor can mount after this effect on a cold open; one delayed
        // rewrite covers that without fighting later typing.
        const timer = window.setTimeout(() => { inputActions.setDraft(text) }, 120)
        return () => { window.clearTimeout(timer) }
      }, [sessionId, inputActions])
      return null
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace', 'uiConversation', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, {
          zh: { quote: '引用文本', fork: '分叉', label: '分叉图', root: '根' },
          en: { quote: 'Quote text', fork: 'Fork', label: 'Fork graph', root: 'Root' },
        }), 'fork-graph: dictionaries')

        let disposeRule = null
        ctx.effect(() => {
          const registerRule = () => {
            if (disposeRule !== null) disposeRule()
            disposeRule = ctx.uiConversation.userText.register(forkAnchorRule)
          }
          registerRule()
          refreshAnchorRule = registerRule
          return () => {
            refreshAnchorRule = () => {}
            if (disposeRule !== null) { disposeRule(); disposeRule = null }
          }
        }, 'fork-graph: anchor rule')

        ctx.effect(() => {
          const rebuild = () => {
            const state = ctx.sessions.list.getSnapshot()
            const archived = new Set(ctx.get('workspaces')?.list?.getSnapshot()?.archivedSessionIds ?? [])
            const next = new Map()
            for (const summary of Object.values(state.byId ?? {})) {
              if (summary.origin === 'subagent') continue
              if (parentOfSummary(state.byId, summary.id) === null) continue
              const parsed = parseTitle(summary.title)
              const anchor = parsed.anchor !== '' ? parsed.anchor : ''
              if (anchor === '') continue
              if (archived.has(summary.id)) continue
              if (!next.has(anchor)) next.set(anchor, summary.id)
            }
            anchorIndex = next
            refreshAnchorRule()
          }
          rebuild()
          const stops = [ctx.sessions.list.subscribe(rebuild)]
          const workspaceList = ctx.get('workspaces')?.list
          if (workspaceList !== undefined && typeof workspaceList.subscribe === 'function') {
            stops.push(workspaceList.subscribe(rebuild))
          }
          return () => { for (const stop of stops) stop() }
        }, 'fork-graph: anchor index')

        const open = (sessionId) => { ctx.uiWorkspace.openSession(sessionId) }

        ctx.slots.inject('conversation.hero.frame', () => ctx.slots.register({
          name: 'conversation.hero.frame',
          id: 'fork-graph-band',
          locale: NS,
          inject: () => ({ open }),
        }, ForkGraphBand))

        // One keyed bubble cell per gesture: `priority: -1` shadows the shipped
        // Quote cell (lowest priority renders) so the replacement keeps Quote
        // and adds Fork.
        ctx.slots.inject('conversation.chat.text-interaction', () => ctx.slots.register({
          name: 'conversation.chat.text-interaction',
          key: 'quote',
          priority: -1,
          locale: NS,
          inject: (sessionId) => ({
            /**
             * Fork the Session at its head as a side child, so the Host records
             * `parentSession` and every Client can rebuild the tree. The title
             * carries the selected text, and the draft is seeded for the child.
             * @param text - the selection captured before the bubble closed.
             */
            forkSelection: (text) => {
              try {
                const anchor = truncateUtf8(titleFrom(text), TITLE_BYTES).trim() || 'Fork'
                writeTrace('start', `${sessionId} -> ${anchor}`, sessionId)
                ctx.sessions.fork({ sessionId, increaseTitle: true, origin: 'side' })
                  .then((childId) => {
                    writeTrace('forked', childId, sessionId)
                    // 0.2.3 records `parentSession`; then the title stays the bare
                    // selection. 0.2.2 drops `origin`, so the title carries it.
                    const recorded = ctx.sessions.list.getSnapshot().byId?.[childId]?.origin === 'side'
                    const title = recorded ? anchor : titleFor(anchor, sessionId)
                    ctx.sessions
                      .using(childId, { source: 'workspaceOperation' }, reference => reference.binding.session.rename(title))
                      .then(() => {
                        writeTrace('renamed', `${childId} -> ${title}${recorded ? ' (side)' : ' (marker)'}`, childId)
                        stashPendingDraft(childId, text)
                        ctx.uiWorkspace.openSession(childId)
                      })
                      .catch((error) => {
                        writeTrace('rename-failed', error instanceof Error ? error.message : String(error), sessionId)
                      })
                  })
                  .catch((error) => {
                    writeTrace('fork-failed', error instanceof Error ? error.message : String(error), sessionId)
                  })
              } catch (error) {
                writeTrace('threw', error instanceof Error ? error.message : String(error), sessionId)
              }
            },
          }),
        }, SelectionMenu))

        ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
          name: 'conversation.user.text.node',
          key: 'forkAnchor',
          locale: NS,
          inject: () => ({ open }),
        }, ForkAnchorLink))

        // Headless list entry: picks up the selected text a fork left for this
        // Session and seeds the composer draft. Returning null adds no UI.
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'fork-draft-pickup',
        }, DraftPickup))
      },
    }
  },
})

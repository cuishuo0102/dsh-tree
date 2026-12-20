window.__ModuleLoader__.load({
  id: '@cuishuo0102/dsh-tree',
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
    const traceListeners = new Set()
    const notifyTrace = () => { for (const listener of traceListeners) listener() }
    const TRACE_KEY = 'dsh.fork-graph.trace.v1'
    const writeTrace = (stage, detail, session) => {
      try {
        window.localStorage.setItem(TRACE_KEY, JSON.stringify({
          stage, detail: String(detail ?? '').slice(0, 120), session: String(session ?? ''), at: Date.now(),
        }))
      } catch { /* storage unavailable */ }
      notifyTrace()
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
    // `@<base36 ms>` is the fork time, so siblings order by creation even after
    // a branch receives new messages. Older titles carry no time part.
    const MARKER = / · ↳([0-9a-z]{2,8})(?:@([0-9a-z]+))?$/iu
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
    const titleFor = (anchor, parentId, at = Date.now()) => {
      const marker = ` · ↳${idKey(parentId)}@${at.toString(36)}`
      const budget = TITLE_BYTES - new TextEncoder().encode(marker).length
      const head = truncateUtf8(anchor, Math.max(budget, 8)).trim()
      return `${head === '' ? 'Fork' : head}${marker}`
    }
    const parseTitle = (title) => {
      if (typeof title !== 'string') return { anchor: '', parentShort: null, at: null }
      const match = title.match(MARKER)
      if (match === null) return { anchor: title.trim(), parentShort: null, at: null }
      const at = match[2] === undefined ? null : Number.parseInt(match[2], 36)
      return {
        anchor: title.slice(0, match.index).trim(),
        parentShort: match[1].toLowerCase(),
        at: Number.isFinite(at) ? at : null,
      }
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
    const BUILD = 'b23'
    // Row config `showCount` (default off): show the hidden-descendant count on a folded node.
    let showCount = false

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
      // Traditional mode: every edge is the title marker a fork writes, so the
      // graph holds exactly the Sessions this plugin created.
      const hasEdge = (id) => parseTitle(byId[id]?.title).parentShort !== null
      // An archived or non-graph ancestor is skipped; its visible children move
      // up to the nearest visible graph ancestor instead of disappearing.
      const visibleParentOf = (id, rootId) => {
        let cursor = parentOfSummary(byId, id)
        const seen = new Set([id])
        while (cursor !== null && cursor !== rootId && (hidden.has(cursor) || !hasEdge(cursor))) {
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
          if (visibleParentOf(id, rootId) !== parentId) continue
          visited.add(id)
          const siblings = children.get(parentId) ?? []
          const parsed = parseTitle(byId[id]?.title)
          siblings.push({
            child: id,
            anchor: parsed.anchor,
            // Strict creation order from the marker; older titles fall back to
            // the list's activity time.
            at: parsed.at ?? (typeof byId[id]?.updatedAt === 'number' ? byId[id].updatedAt : 0),
          })
          children.set(parentId, siblings)
          visit(id)
        }
      }
      visit(rootId)
      // Oldest first in every sibling row; the list itself arrives newest first.
      for (const siblings of children.values()) siblings.sort((a, b) => a.at - b.at)
      if (children.size > 0) return { rootId, children }
      // A fork whose parent is missing from the list still names a root: itself.
      return parseTitle(byId[sessionId]?.title).parentShort === null ? null : { rootId: sessionId, children }
    }

    // Scroll target the next opened node should land at: the transcript
    // position of the Session the click came from.
    let pendingScroll = null
    // The mind map's own viewport position, kept across re-renders and
    // remounts so clicking a node does not jump the graph to the top-left.
    let savedGraphScroll = null
    const SCROLL_TRACE_KEY = 'dsh.fork-graph.scroll.v1'
    const traceScroll = (stage, data) => {
      try {
        window.localStorage.setItem(SCROLL_TRACE_KEY, JSON.stringify({ stage, ...data, at: Date.now() }))
      } catch { /* storage unavailable */ }
    }
    const HEIGHT_KEY = 'dsh.fork-graph.height.v1'
    const readHeight = () => {
      try {
        const raw = window.localStorage.getItem(HEIGHT_KEY)
        const value = raw === null ? null : Number(raw)
        return Number.isFinite(value) && value > 0 ? value : null
      } catch {
        return null
      }
    }
    const writeHeight = (value) => {
      try { window.localStorage.setItem(HEIGHT_KEY, String(value)) } catch { /* storage unavailable */ }
    }
    const COLLAPSE_KEY = 'dsh.fork-graph.collapsed.v1'
    const readCollapsed = () => {
      try {
        const raw = window.localStorage.getItem(COLLAPSE_KEY)
        const parsed = raw === null ? [] : JSON.parse(raw)
        return new Set(Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string') : [])
      } catch {
        return new Set()
      }
    }
    const writeCollapsed = (set) => {
      try { window.localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...set])) } catch { /* storage unavailable */ }
    }
    // Host-shared fold set (null until the settings read lands) and its listeners.
    // localStorage stays as the offline fallback and the first-paint cache.
    let hostCollapsed = null
    let hostRevision
    const collapsedListeners = new Set()
    const notifyCollapsed = () => { for (const listener of collapsedListeners) listener() }
    const adoptCollapsed = (list) => {
      hostCollapsed = list
      writeCollapsed(new Set(list))
      notifyCollapsed()
    }
    /** Count every descendant of one node in the full tree. */
    const countDescendants = (children, id) => {
      let total = 0
      for (const kid of children.get(id) ?? []) total += 1 + countDescendants(children, kid.child)
      return total
    }
    /** Drop every child of a collapsed node; the node itself stays as a leaf. */
    const pruneGraph = (graph, collapsed) => {
      const children = new Map()
      const hidden = new Map()
      const visit = (id) => {
        if (collapsed.has(id)) {
          hidden.set(id, countDescendants(graph.children, id))
          return
        }
        const kids = graph.children.get(id) ?? []
        if (kids.length > 0) children.set(id, kids)
        for (const kid of kids) visit(kid.child)
      }
      visit(graph.rootId)
      return { rootId: graph.rootId, children, hidden }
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
      '.fork-graph-bar{position:relative;display:flex;flex-direction:column;align-items:stretch;'
        + 'flex:0 0 auto;max-height:50vh;max-width:100%;overflow:hidden;padding:8px 0 0;'
        + 'box-sizing:border-box;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary);'
        + 'user-select:none;-webkit-user-select:none}',
      '.fork-graph-scroll{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;'
        + 'align-items:flex-start;gap:4px;overflow:auto;padding:0 16px 10px;cursor:grab}',
      '.fork-graph-scroll[data-panning]{cursor:grabbing}',
      '.fork-graph-handle{position:absolute;left:0;right:0;bottom:0;height:14px;z-index:2;'
        + 'display:flex;align-items:center;justify-content:center;cursor:row-resize;'
        + 'opacity:0;pointer-events:none}',
      '.fork-graph-bar:hover .fork-graph-handle,.fork-graph-bar:focus-within .fork-graph-handle{'
        + 'opacity:1;pointer-events:auto}',
      '.fork-graph-handle::before{content:\'\';width:36px;height:4px;border-radius:2px;'
        + 'background:var(--dsw-alias-border-l3)}',
      '@media (hover:none){.fork-graph-handle{opacity:1;pointer-events:auto}}',
      '.fork-graph-label{position:sticky;top:0;z-index:3;white-space:nowrap;'
        + 'color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);'
        + 'padding:2px 0 4px}',
      '.fork-graph-map{position:relative;flex:0 0 auto;width:var(--map-w);height:var(--map-h);'
        + 'margin-bottom:8px}',
      '.fork-graph-edges{position:absolute;left:0;top:0;overflow:visible}',
      '.fork-graph-edges path{fill:none;stroke:var(--dsw-alias-border-l3);stroke-width:1}',
      '.fork-graph-node{position:absolute;left:var(--map-x);top:var(--map-y);'
        + 'width:168px;height:24px;box-sizing:border-box;display:flex;align-items:stretch;'
        + 'border-radius:999px;corner-shape:round;overflow:hidden;'
        + 'border:0.5px solid var(--dsw-alias-border-l3);background:transparent;'
        + 'color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13)}',
      '.fork-graph-node-label{flex:1 1 auto;min-width:0;padding:0 10px;border:0;'
        + 'background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;'
        + 'line-height:22px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.fork-graph-collapse{flex:0 0 20px;padding:0;border:0;opacity:0;'
        + 'border-left:0.5px solid var(--dsw-alias-border-l3);background:transparent;'
        + 'color:var(--dsw-alias-label-secondary);font:inherit;line-height:22px;cursor:pointer}',
      '.fork-graph-node[data-active]{background:var(--dsw-alias-appearance-selected-fill);'
        + 'border-color:var(--dsw-alias-border-selected);font-weight:500}',
      '@media (hover:hover){.fork-graph-node:hover{background:var(--dsw-alias-interactive-bg-hover)}'
        + '.fork-graph-node[data-active]:hover{background:var(--dsw-alias-appearance-selected-fill)}'
        + '.fork-graph-node:hover .fork-graph-collapse,.fork-graph-node:focus-within .fork-graph-collapse{opacity:1}'
        + '.fork-graph-collapse:hover{color:var(--dsw-alias-label-primary)}}',
      '@media (hover:none){.fork-graph-collapse{opacity:1}}',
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
      const [, forceTrace] = React.useReducer(count => count + 1, 0)
      React.useEffect(() => {
        traceListeners.add(forceTrace)
        return () => { traceListeners.delete(forceTrace) }
      }, [])
      const byId = props.useSessions(snapshot => snapshot.byId) ?? {}
      // Archived Sessions leave the sidebar; they leave the graph with it.
      const archived = props.useWorkspaces(snapshot => snapshot.archivedSessionIds) ?? []
      const [collapsed, setCollapsed] = React.useState(() =>
        hostCollapsed === null ? readCollapsed() : new Set(hostCollapsed))
      React.useEffect(() => {
        const sync = () => { if (hostCollapsed !== null) setCollapsed(new Set(hostCollapsed)) }
        collapsedListeners.add(sync)
        sync()
        return () => { collapsedListeners.delete(sync) }
      }, [])
      const [probe, setProbe] = React.useState(null)
      const [sessionId, setSessionId] = React.useState(null)
      const [bandHeight, setBandHeight] = React.useState(readHeight)
      const [viewportHeight, setViewportHeight] = React.useState(() => window.innerHeight)
      const barRef = React.useRef(null)
      const dragRef = React.useRef(null)
      const graphScrollRef = React.useRef(null)
      const onGraphScroll = (event) => {
        savedGraphScroll = {
          top: event.currentTarget.scrollTop,
          left: event.currentTarget.scrollLeft,
        }
      }
      React.useEffect(() => {
        const onResize = () => { setViewportHeight(window.innerHeight) }
        window.addEventListener('resize', onResize)
        return () => { window.removeEventListener('resize', onResize) }
      }, [])
      React.useEffect(() => {
        const max = Math.max(80, viewportHeight * 0.5)
        setBandHeight(previous => previous === null ? null : Math.min(previous, max))
      }, [viewportHeight])
      const startDrag = (event) => {
        if (event.button !== 0) return
        event.preventDefault()
        const bar = barRef.current
        if (bar === null) return
        dragRef.current = { y: event.clientY, height: bar.getBoundingClientRect().height }
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }
      const moveDrag = (event) => {
        const drag = dragRef.current
        if (drag === null) return
        const max = Math.max(80, viewportHeight * 0.5)
        const next = Math.min(max, Math.max(80, drag.height + event.clientY - drag.y))
        setBandHeight(next)
      }
      const endDrag = (event) => {
        if (dragRef.current === null) return
        dragRef.current = null
        event.currentTarget.releasePointerCapture?.(event.pointerId)
        const bar = barRef.current
        if (bar !== null) {
          const height = Math.round(bar.getBoundingClientRect().height)
          setBandHeight(height)
          writeHeight(height)
        }
      }
      // Left-button drag pans the scrollable graph; a moved drag swallows the
      // click that would otherwise open the node under the pointer.
      const panRef = React.useRef(null)
      const suppressClickRef = React.useRef(false)
      const startPan = (event) => {
        if (event.button !== 0) return
        const element = event.currentTarget
        // No capture yet: capturing on pointerdown retargets the click to this
        // container and a plain click would never reach the node button.
        panRef.current = {
          x: event.clientX,
          y: event.clientY,
          left: element.scrollLeft,
          top: element.scrollTop,
          moved: false,
          pointerId: event.pointerId,
        }
      }
      const movePan = (event) => {
        const pan = panRef.current
        if (pan === null) return
        const dx = event.clientX - pan.x
        const dy = event.clientY - pan.y
        if (!pan.moved && Math.hypot(dx, dy) < 4) return
        const element = event.currentTarget
        if (!pan.moved) {
          pan.moved = true
          element.setPointerCapture?.(pan.pointerId)
          element.dataset.panning = ''
        }
        element.scrollLeft = pan.left - dx
        element.scrollTop = pan.top - dy
      }
      const endPan = (event) => {
        const pan = panRef.current
        if (pan === null) return
        panRef.current = null
        const element = event.currentTarget
        delete element.dataset.panning
        if (pan.moved) {
          element.releasePointerCapture?.(pan.pointerId)
          suppressClickRef.current = true
        }
      }
      const swallowClick = (event) => {
        if (!suppressClickRef.current) return
        suppressClickRef.current = false
        event.preventDefault()
        event.stopPropagation()
      }
      // The <style> element is a real node in the conversation body, so it
      // carries no layout box while still naming the Session this frame shows.
      // The body can switch Session in place, so the marking attribute is
      // observed instead of read once at mount.
      React.useEffect(() => {
        if (probe === null) return undefined
        // Resolve the marking attribute on every change instead of binding one
        // host element: archiving the current Session drops that attribute and
        // the body may be re-mounted without it before the next Session loads.
        const update = () => {
          setSessionId(probe.closest?.('[data-conversation-session]')?.getAttribute('data-conversation-session') ?? null)
        }
        update()
        const observer = new MutationObserver(update)
        observer.observe(document.body, { attributes: true, attributeFilter: ['data-conversation-session'], subtree: true })
        return () => { observer.disconnect() }
      }, [probe])
      // Node navigation: remember the transcript scroll before switching, then
      // replay it while the child's history renders (the fork carries the same
      // prefix). User input cancels the replay.
      const openNode = (id) => {
        const host = probe?.closest?.('[data-conversation-content]') ?? null
        const scroller = host?.querySelector?.('[data-conversation-scroll]') ?? null
        pendingScroll = scroller === null ? null : { sessionId: id, top: scroller.scrollTop, at: Date.now() }
        traceScroll('click', {
          from: sessionId, to: id, found: scroller !== null,
          top: scroller === null ? null : scroller.scrollTop,
          height: scroller === null ? null : scroller.scrollHeight,
        })
        props.open(id)
      }
      React.useEffect(() => {
        if (probe === null || sessionId === null) return undefined
        if (pendingScroll === null || pendingScroll.sessionId !== sessionId
          || Date.now() - pendingScroll.at > 10000) {
          traceScroll('skip', {
            sessionId, pending: pendingScroll === null ? null : pendingScroll.sessionId,
          })
          return undefined
        }
        const target = pendingScroll.top
        // History loads after the switch; keep replaying while the content
        // grows so the landing is not lost to the empty first frame.
        const deadline = Date.now() + 6000
        let stopped = false
        const host = probe.closest?.('[data-conversation-content]') ?? null
        const scroller = host?.querySelector?.('[data-conversation-scroll]') ?? null
        const cancel = () => { stopped = true; pendingScroll = null }
        scroller?.addEventListener('wheel', cancel, { passive: true, once: true })
        scroller?.addEventListener('pointerdown', cancel, { passive: true, once: true })
        let tracedAt = 0
        const apply = () => {
          if (stopped) return
          const current = probe.closest?.('[data-conversation-content]')
            ?.querySelector?.('[data-conversation-scroll]') ?? null
          if (Date.now() - tracedAt > 200) {
            tracedAt = Date.now()
            traceScroll('apply', {
              sessionId, target, found: current !== null,
              top: current === null ? null : Math.round(current.scrollTop),
              height: current === null ? null : current.scrollHeight,
              client: current === null ? null : current.clientHeight,
            })
          }
          if (current !== null && current.scrollHeight > 0) {
            const max = Math.max(0, current.scrollHeight - current.clientHeight)
            const goal = Math.min(target, max)
            if (Math.abs(current.scrollTop - goal) > 1) current.scrollTop = goal
          }
          if (Date.now() >= deadline) {
            pendingScroll = null
            return
          }
          requestAnimationFrame(apply)
        }
        const frame = requestAnimationFrame(apply)
        return () => {
          stopped = true
          cancelAnimationFrame(frame)
          scroller?.removeEventListener('wheel', cancel)
          scroller?.removeEventListener('pointerdown', cancel)
        }
      }, [probe, sessionId])
      const label = (id) => {
        const summary = byId[id]
        const anchor = parseTitle(summary?.title).anchor
        if (anchor !== '') return anchor
        const fallback = typeof summary?.displayTitle === 'string' ? summary.displayTitle.trim() : ''
        return fallback !== '' ? fallback : idKey(id)
      }
      const graph = sessionId === null ? null : treeOf(byId, sessionId, new Set(archived))
      const toggleCollapse = (id) => {
        const next = new Set(collapsed)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        setCollapsed(next)
        writeCollapsed(next)
        if (typeof props.saveCollapsed === 'function') props.saveCollapsed(next)
      }
      const pruned = graph === null ? null : pruneGraph(graph, collapsed)
      const layout = pruned === null ? null : layoutGraph(pruned)
      React.useEffect(() => {
        const element = graphScrollRef.current
        if (element === null || savedGraphScroll === null) return
        element.scrollTop = savedGraphScroll.top
        element.scrollLeft = savedGraphScroll.left
      }, [layout])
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
        && parseTitle(selfSummary.title).parentShort !== null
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
      const showHandle = layout !== null && layout.height + 48 > viewportHeight / 3
      return h(React.Fragment, null,
        h('style', { key: 'style', ref: setProbe }, STYLE),
        diagnostic === null ? null : h('div', { key: 'trace', className: 'fork-graph-trace' }, diagnostic),
        layout === null ? null : h('div', {
          key: 'bar',
          className: 'fork-graph-bar',
          ref: barRef,
          style: bandHeight === null ? undefined : { height: `${bandHeight}px` },
        },
          h('div', {
            key: 'scroll',
            className: 'fork-graph-scroll',
            ref: graphScrollRef,
            onScroll: onGraphScroll,
            onPointerDown: startPan,
            onPointerMove: movePan,
            onPointerUp: endPan,
            onPointerCancel: endPan,
            onClickCapture: swallowClick,
          },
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
              layout.nodes.map(node => {
                const kids = graph.children.get(node.id) ?? []
                const folded = kids.length > 0 && collapsed.has(node.id)
                const text = node.depth === 0
                  ? `${props.t('root')} · ${label(node.id)}`
                  : label(node.id)
                return h('div', {
                  key: node.id,
                  className: 'fork-graph-node',
                  'data-active': sessionId === node.id ? '' : undefined,
                  style: { '--map-x': `${node.x}px`, '--map-y': `${node.y}px` },
                  title: [label(node.id), node.id, typeof node.anchor === 'string' ? node.anchor : '']
                    .filter(part => part !== '').join(' — '),
                },
                  h('button', {
                    key: 'label',
                    type: 'button',
                    className: 'fork-graph-node-label',
                    onClick: () => { openNode(node.id) },
                  }, text),
                  kids.length === 0 ? null : h('button', {
                    key: 'collapse',
                    type: 'button',
                    className: 'fork-graph-collapse',
                    'aria-label': folded ? props.t('expand') : props.t('collapse'),
                    'aria-expanded': folded ? 'false' : 'true',
                    title: folded ? props.t('expand') : props.t('collapse'),
                    onClick: (event) => {
                      event.stopPropagation()
                      toggleCollapse(node.id)
                    },
                  }, folded ? (showCount ? `+${countDescendants(graph.children, node.id)}` : '+') : '−'))
              }))),
          showHandle ? h('div', {
            key: 'handle',
            className: 'fork-graph-handle',
            role: 'separator',
            'aria-orientation': 'horizontal',
            'aria-label': props.t('resize'),
            title: props.t('resize'),
            onPointerDown: startDrag,
            onPointerMove: moveDrag,
            onPointerUp: endDrag,
            onPointerCancel: endDrag,
          }) : null),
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
      inject: ['slots', 'locale', 'uiWorkspace', 'uiConversation', 'sessions', 'remote', 'remote.settings'],
      apply(ctx, config) {
        showCount = config?.showCount === true
        ctx.effect(() => ctx.locale.register(NS, {
          zh: { quote: '引用文本', fork: '分叉', label: '分叉图', root: '根', collapse: '收起', expand: '展开', resize: '拖动调整分叉图高度' },
          en: { quote: 'Quote text', fork: 'Fork', label: 'Fork graph', root: 'Root', collapse: 'Collapse', expand: 'Expand', resize: 'Drag to resize the fork graph' },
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

        const SETTINGS_NS = 'fork-graph'
        const readFolded = (view) => {
          const value = view?.value?.collapsed ?? view?.user?.collapsed
          return Array.isArray(value) ? value.filter(id => typeof id === 'string') : []
        }
        const refreshHostCollapsed = async () => {
          try {
            const described = await ctx.remote.settings.describe()
            const namespace = (described.namespaces ?? []).find(candidate => candidate.ns === SETTINGS_NS)
            hostRevision = namespace?.revision
            adoptCollapsed(readFolded(namespace))
          } catch {
            // Settings unavailable: keep the browser-local fold state.
          }
        }
        ctx.effect(() => {
          void refreshHostCollapsed()
          const stops = [
            ctx.remote.$on('settings/document-updated', () => { void refreshHostCollapsed() }),
            ctx.on('connection/reset', () => { void refreshHostCollapsed() }),
          ]
          return () => { for (const stop of stops) stop() }
        }, 'fork-graph: shared fold state')
        const saveCollapsed = (set) => {
          const next = [...set]
          adoptCollapsed(next)
          void ctx.remote.settings
            .update(SETTINGS_NS, { collapsed: next }, hostRevision)
            .then((view) => {
              hostRevision = view?.revision ?? hostRevision
              adoptCollapsed(readFolded(view))
            })
            .catch(() => {
              // Conflict or refusal: show what the Host actually holds.
              void refreshHostCollapsed()
            })
        }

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
          inject: () => ({ open, saveCollapsed }),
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
             * Fork the Session at its head as an ordinary Session. The child
             * title carries the selected text plus the parent's short id, which
             * is the durable edge every Client rebuilds the tree from.
             * @param text - the selection captured before the bubble closed.
             */
            forkSelection: (text) => {
              try {
                const anchor = truncateUtf8(titleFrom(text), TITLE_BYTES).trim() || 'Fork'
                writeTrace('start', `${sessionId} -> ${anchor}`, sessionId)
                ctx.sessions.fork({ sessionId, increaseTitle: true })
                  .then((childId) => {
                    writeTrace('forked', childId, sessionId)
                    const title = titleFor(anchor, sessionId)
                    ctx.sessions
                      .using(childId, { source: 'workspaceOperation' }, reference => reference.binding.session.rename(title))
                      .then(() => {
                        writeTrace('renamed', `${childId} -> ${title} (marker)`, childId)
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

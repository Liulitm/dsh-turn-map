/**
 * Offline smoke test for dsh-turn-map/client.js.
 *
 * Loads the bundle exactly the way the browser module loader does, then calls
 * apply() against a stub Cordis context and renders the view component once
 * with stub props. The point is to catch apply-time throws and obvious
 * component errors without touching a running DSH.
 *
 * Run: node smoke.mjs
 */

const registered = []
const effects = []
const provided = []
const viewRegistrations = []

/**
 * Pending effects. React runs them after commit, so the test collects them
 * during render and flushes once the tree exists and refs are attached.
 */
const pendingEffects = []

/**
 * What `closest('[data-conversation-scroll]')` finds from the map root.
 *
 * Null by default, which models a shell that has no conversation scroll
 * container around the view: the surface mark then does nothing and the map
 * still renders. The composer-hiding test points this at a stub element.
 */
let closestResult = null

/**
 * One attribute-carrying stand-in for the conversation scroll container.
 *
 * The view marks the container so the stylesheet can hide the composer, which is
 * a sibling of the view and therefore unreachable from its own tree. Only the
 * attribute bookkeeping matters here.
 */
function createFakeScroller() {
  const attributes = new Set()
  return {
    setAttribute: (name) => { attributes.add(name) },
    removeAttribute: (name) => { attributes.delete(name) },
    hasAttribute: (name) => attributes.has(name),
  }
}

/** A fake DOM node standing in for the map viewport, tall enough to scroll. */
function createFakeNode() {
  const listeners = new Map()
  let scrollTop = 0
  const node = {
    scrollHeight: 1400,
    clientHeight: 900,
    get scrollTop() { return scrollTop },
    set scrollTop(value) {
      if (value === scrollTop) return
      scrollTop = value
      // A real element fires `scroll` after the assignment; firing it
      // synchronously keeps the test's ordering deterministic.
      const fn = listeners.get('scroll')
      if (fn !== undefined) fn({ target: node })
    },
    addEventListener: (name, fn) => { listeners.set(name, fn) },
    removeEventListener: (name) => { listeners.delete(name) },
    dispatch: (name, event) => {
      const fn = listeners.get(name)
      if (fn === undefined) throw new Error(`no '${name}' listener installed`)
      fn(event)
    },
    listenerCount: () => listeners.size,
    // The bridge redraw walks the rendered rows; there are none in the stub, so
    // an empty list is the honest answer and the draw is a no-op. `closest` is
    // how the view finds the scroll container to mark; by default the stub has
    // no ancestors, so it reports none and the mark is skipped.
    querySelectorAll: () => [],
    querySelector: () => null,
    closest: () => closestResult,
  }
  return node
}

const fakeRoot = createFakeNode()

/**
 * The query cell the search tests drive.
 *
 * The bundle reads it through `useState`, so a mutable holder lets a test type
 * into the box without a real React reconciler. It stays '' for every other
 * assertion, which keeps those renders in the unfiltered state.
 */
/**
 * The three state cells the bundle reads through `useState`, as mutable
 * holders. A real reconciler is not available, so a test drives these directly
 * instead of typing into the box:
 * - `query` is the search text (string),
 * - `folded` is the "hits only" toggle (boolean),
 * - `cursor` is the hit the reader is parked on (number).
 */
const searchState = { query: '', folded: true, cursor: 0 }

/**
 * What the fold toggle's initializer returned on the last render.
 *
 * `seen` records the value read from storage, so the tests can prove the
 * preference is loaded on mount rather than hardcoded.
 */
const foldState = { seen: undefined }

/**
 * The measured list width, which decides how many cards go in a row.
 *
 * 1280 is the four-column breakpoint, so the layout assertions below see the
 * same grouping the full-width stylesheet produces.
 */
const layoutState = { width: 1280 }

/** Minimal React surface the bundle actually uses. */
const React = {
  createElement: (type, props, ...children) => {
    const element = { type, props: props ?? {}, children }
    // Attach object refs the way React's commit phase does. The map root is
    // the only element the bundle refs, and it needs a DOM-like node.
    if (element.props.ref !== undefined && element.props.ref !== null
      && typeof element.props.ref === 'object') {
      element.props.ref.current = fakeRoot
    }
    return element
  },
  useMemo: (factory) => factory(),
  useCallback: (fn) => fn,
  useRef: (initial) => ({ current: initial ?? null }),
  useEffect: (effect) => { pendingEffects.push(effect) },
  // The surface mark runs in a layout effect so the composer never flashes. The
  // stub treats it like an ordinary effect: order is what the tests check.
  useLayoutEffect: (effect) => { pendingEffects.push(effect) },
  // The bundle has four state cells, told apart by the type of their initial
  // value: the search query (string), the fold toggle (boolean), the hit cursor
  // (number starting at 0), and the measured list width (number starting
  // negative). Tests drive them through `searchState` and `layoutState`.
  //
  // A function initial value is React's lazy initializer and is called once, the
  // way React does: the fold preference reads storage that way so the read
  // happens on mount only.
  useState: (initialOrInitializer) => {
    const initial = typeof initialOrInitializer === 'function'
      ? initialOrInitializer()
      : initialOrInitializer
    if (typeof initial === 'string') {
      return [searchState.query, (next) => {
        searchState.query = typeof next === 'function' ? next(searchState.query) : next
      }]
    }
    if (typeof initial === 'boolean') {
      // The fold cell is the only boolean state, and it is initialized from the
      // stored preference. Record what the initializer returned so a test can
      // check the read, then hand back the holder the tests drive.
      foldState.seen = initial
      return [searchState.folded, (next) => {
        searchState.folded = typeof next === 'function' ? next(searchState.folded) : next
      }]
    }
    if (typeof initial === 'number') {
      // A negative start marks the width cell; zero marks the hit cursor.
      if (initial < 0) {
        return [layoutState.width, (next) => {
          layoutState.width = typeof next === 'function' ? next(layoutState.width) : next
        }]
      }
      return [searchState.cursor, (next) => {
        searchState.cursor = typeof next === 'function' ? next(searchState.cursor) : next
      }]
    }
    return [initial, () => {}]
  },
}

const loaded = []
/**
 * Deterministic animation frames. The wheel pan eases toward its target over
 * several frames, so the test owns the clock: queued callbacks run only when
 * the test pumps them.
 */
const frameQueue = []
/**
 * A minimal localStorage, so the fold preference can be exercised for real:
 * the tests check that the choice is read on mount and written on change.
 */
const storage = new Map()
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)) },
  removeItem: (key) => { storage.delete(key) },
}

globalThis.window = {
  __ModuleLoader__: {
    load: (registration) => { loaded.push(registration) },
  },
  localStorage: globalThis.localStorage,
  setTimeout: (fn) => { fn(); return 0 },
  getComputedStyle: () => ({ overflowY: 'auto' }),
  requestAnimationFrame: (fn) => {
    frameQueue.push(fn)
    return frameQueue.length
  },
  cancelAnimationFrame: () => { frameQueue.length = 0 },
  // The view falls back to a resize listener when ResizeObserver is absent, so
  // the stub needs the pair even though the tests never fire it.
  addEventListener: () => {},
  removeEventListener: () => {},
}

/** Run every queued frame, up to a cap that would mean the loop never settles. */
function pumpFrames(limit = 200) {
  let frames = 0
  while (frameQueue.length > 0) {
    if (++frames > limit) throw new Error('animation frames did not settle')
    const batch = frameQueue.splice(0, frameQueue.length)
    for (const fn of batch) fn()
  }
  return frames
}

/**
 * Stylesheets the bundle installed, keyed by their element id.
 *
 * The fake head does not keep the text, but the sticky search panel is a CSS
 * fact that no DOM-less assertion can reach, so the stylesheet is captured here
 * and inspected directly. Kept even after the effect's cleanup removes the
 * element: the stub disposes every effect immediately, and the CSS is what the
 * assertion needs, not the element's lifetime.
 */
const loadedStyles = new Map()

globalThis.document = {
  getElementById: (id) => (loadedStyles.has(id)
    ? { id, textContent: loadedStyles.get(id), remove: () => {} }
    : null),
  createElement: () => ({ id: '', textContent: '', dataset: {} }),
  head: {
    appendChild: (element) => {
      if (typeof element.id === 'string' && element.id !== '') {
        loadedStyles.set(element.id, element.textContent)
      }
    },
  },
  querySelectorAll: () => [],
}

// Import the bundle for its side effect: it registers with the fake loader.
await import('./client.js')

if (loaded.length !== 1) throw new Error(`expected 1 registration, got ${loaded.length}`)
const registration = loaded[0]
if (registration.id !== 'dsh-turn-map') throw new Error(`unexpected id ${registration.id}`)

const bundle = registration.factory((specifier) => {
  if (specifier === 'react') return React
  throw new Error(`unexpected require: ${specifier}`)
})

if (!Array.isArray(bundle.inject)) throw new Error('bundle.inject must be an array')

const localeTables = {}
const ctx = {
  effect: (factory, label) => {
    effects.push(label)
    const dispose = factory()
    if (typeof dispose === 'function') dispose()
  },
  locale: {
    register: (ns, tables) => { localeTables[ns] = tables },
    bind: (ns) => (key, params) => {
      const template = localeTables[ns]?.zh?.[key]
      if (template === undefined) throw new Error(`missing locale key ${key}`)
      return params === undefined
        ? template
        : template.replace(/\{(\w+)\}/g, (_, name) => String(params[name]))
    },
  },
  slots: {
    inject: (name, factory) => { registered.push(name); factory() },
    register: (options, Component) => {
      viewRegistrations.push({ options, Component })
      return () => {}
    },
  },
  sessions: { binding: () => ({ session: { loadThrough: () => Promise.resolve() } }) },
  uiSession: { provide: (descriptor) => { provided.push(descriptor); return () => {} } },
  uiConversation: {
    binding: () => ({ target: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }) }),
  },
}

bundle.apply(ctx)

// The bundle must declare the locale namespace it registered.
if (localeTables.dshTurnMap === undefined) throw new Error('locale namespace not registered')
// The view tab must land in conversation.view, after chat/trajectory/team.
if (registered[0] !== 'conversation.view') throw new Error(`unexpected slot ${registered[0]}`)
const view = viewRegistrations[0]
if (view === undefined) throw new Error('view component not registered')
if (view.options.id !== 'turn-map') throw new Error(`unexpected view id ${view.options.id}`)
if (view.options.order !== 30) throw new Error(`unexpected order ${view.options.order}`)
// This bundle must NOT contribute a standard Session hook. `useChat` already
// belongs to ui-chat's own provide descriptor, and claiming the same hook name
// twice throws `duplicate hook 'chat'` out of whichever plugin materializes
// second — with ui-chat being a required boot entry, that fails web boot.
if (provided.length !== 0) {
  throw new Error(`uiSession.provide must not be called, got ${provided.length} descriptor(s)`)
}
// Only conversation.view may be touched: registering into any other slot at
// apply time risks the same undeclared-slot race.
if (registered.length !== 1) throw new Error(`unexpected slot registrations: ${registered.join(', ')}`)

// Render once with three turns to exercise the card path end to end.
const t = ctx.locale.bind('dshTurnMap')
const outline = [
  // The outline previews are deliberately short: the cards must show the full
  // text from the Chat snapshot instead, so a preview leaking through is a bug.
  { turn: 1, seq: 10, prompt: '第一轮的提问…', response: '预览一' },
  { turn: 2, seq: 20, prompt: '第二轮的提问…', response: '' },
  { turn: 3, seq: 30, prompt: '第三轮的提问…', response: '预览三' },
]
const visible = (node) => ({ visibility: 'visible', ...node })
const nodeTable = {
  u1: visible({ anchorSeq: 11, kind: 'user', data: { content: [{ type: 'text', text: '第一轮完整的提问全文，比预览长得多' }] } }),
  // Chat publishes the reply under the step kind, not the raw `assistant`
  // projection name. Matching the wrong name yields no text.
  a1: visible({ anchorSeq: 12, kind: 'assistant-step', data: { blocks: [{ kind: 'text', text: '第一轮的完整回答全文' }] } }),
  u3: visible({ anchorSeq: 29, kind: 'user', data: { content: [{ type: 'text', text: '第三轮的提问' }] } }),
  a3: visible({ anchorSeq: 30, kind: 'assistant-step', data: { blocks: [{ kind: 'text', text: '第三轮的回答' }] } }),
}
const chat = {
  nodes: {
    get: (key) => nodeTable[key],
    values: () => Object.values(nodeTable),
  },
  // A turn's nodes in anchor order: the prompt first, then the reply.
  locations: {
    getTurn: (turn) => {
      if (turn === 1) return ['u1', 'a1']
      if (turn === 3) return ['u3', 'a3']
      return []
    },
  },
}

const tree = view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})

// This render registered seven effects: the surface mark (a layout effect, so
// the composer never flashes), the width observer, the scroll restore, the
// bridge redraw, the fold-preference write, the search reveal, and the cursor
// reset when the query changes. The wheel pan is gone with the vertical layout,
// and the history page is not an effect either — older turns load from the
// scroll handler, on demand, so opening the map does not page the whole history
// in.
const mountEffects = pendingEffects.splice(0, pendingEffects.length)
if (mountEffects.length !== 7) throw new Error(`expected 7 effects, got ${mountEffects.length}`)

// The first marks the scroll container, the second observes the width, the third
// restores the scroll position, the fourth redraws the bridges, the fifth stores
// the fold preference. The last two are search effects that do nothing while the
// query is empty.
const restoreEffect = mountEffects[2]

// The map hides the composer while it is showing, by marking the conversation
// scroll container. The composer is a sibling of the view, so the mark is the
// only handle the stylesheet can key off.
const scroller = createFakeScroller()
closestResult = scroller
view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's-surface',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const surfaceEffects = pendingEffects.splice(0, pendingEffects.length)
const disposeSurface = surfaceEffects[0]()
if (!scroller.hasAttribute('data-dtm-surface')) {
  throw new Error('the map did not mark its scroll container, so the composer stays visible')
}
// Two maps can share one container (a split pane). The first unmount must not
// strip the mark the second still needs, or the composer reappears under it.
const secondScroller = createFakeScroller()
closestResult = secondScroller
view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's-surface-2',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const secondEffects = pendingEffects.splice(0, pendingEffects.length)
const disposeSecond = secondEffects[0]()
// Both maps claim the same container in the split-pane case, so point the second
// one at the first's scroller to model it.
const shared = createFakeScroller()
closestResult = shared
view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's-surface-3',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const firstOfPair = pendingEffects.splice(0, pendingEffects.length)[0]()
view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's-surface-4',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const secondOfPair = pendingEffects.splice(0, pendingEffects.length)[0]()
firstOfPair()
if (!shared.hasAttribute('data-dtm-surface')) {
  throw new Error('unmounting one of two maps stripped the mark the other still needs')
}
secondOfPair()
if (shared.hasAttribute('data-dtm-surface')) {
  throw new Error('the mark survived the last map unmounting, so the composer would stay hidden')
}
disposeSurface()
disposeSecond()
closestResult = null

// Older turns load on demand: opening the map must page nothing, because the
// Chat window it would extend is what makes the conversation slow to remount.
const eagerSeqs = []
view.Component({
  t,
  useProjection: () => outline,
  useChat: () => ({ nodes: { get: () => undefined, values: () => [] }, locations: { getTurn: () => [] } }),
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: (seq) => { eagerSeqs.push(seq); return Promise.resolve() },
})
const eagerEffects = pendingEffects.splice(0, pendingEffects.length)
for (const effect of eagerEffects) effect()
if (eagerSeqs.length !== 0) {
  throw new Error(`opening the map paged history eagerly: ${eagerSeqs.join(',')}`)
}

/** Walk the element tree collecting text nodes. */
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  // Function components are elements too; the bundle builds cards that way.
  if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}))
  return (node.children ?? []).map(textOf).join('')
}

const rendered = textOf(tree)
for (const expected of [
  '第 1 轮', '第 2 轮', '前往',
  // Full text from the Chat snapshot, not the truncated outline preview.
  '第一轮完整的提问全文，比预览长得多',
  '第一轮的完整回答全文',
]) {
  if (!rendered.includes(expected)) throw new Error(`rendered output missing ${JSON.stringify(expected)}`)
}
// Turn 2 has no Chat nodes, so it falls back to the outline prompt preview.
if (!rendered.includes('第二轮的提问…')) throw new Error('turn 2 prompt fallback missing')
// A preview must never win over full text for a turn that has Chat nodes.
if (rendered.includes('第一轮的提问…')) throw new Error('outline prompt preview leaked into a resolved card')
if (rendered.includes('预览一')) throw new Error('outline response preview leaked into a resolved card')

// Turn 3 has no rewind marker, so it renders like any other turn: full text and
// a `前往` button. The map no longer knows anything about rewinds.
if (!rendered.includes('第三轮的提问')) throw new Error('turn 3 prompt missing')
if (!rendered.includes('第三轮的回答')) throw new Error('turn 3 answer missing')

// Count the go buttons: one per navigable turn.
const goButtons = []
const collect = (node) => {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) { node.forEach(collect); return }
  if (typeof node !== 'object') return
  if (typeof node.type === 'function') { collect(node.type(node.props ?? {})); return }
  if (node.props !== undefined && node.props.className === 'dtm-go') goButtons.push(node)
  ;(node.children ?? []).forEach(collect)
}
collect(tree)
// Every turn is navigable now.
if (goButtons.length !== 3) throw new Error(`expected 3 go buttons, got ${goButtons.length}`)

// 「前往」must leave the map by clicking the host's Chat tab. DSH 0.2.3-alpha.2
// turned openView(view, focus) into a focus request delivered only to a View
// whose Definition accepts that focus kind; Chat accepts none, so the old
// openView('chat', '') was silently dropped and the button did nothing. The
// Chat tab is the fixed first tab and its click runs the shell's selectView.
{
  const clicked = []
  const landed = []
  const chatTabButton = { click: () => { clicked.push('chat') } }
  const strip = {
    querySelector: (selector) => (selector === '[role="tab"]' ? chatTabButton : null),
  }
  // The tab strip lives in the header, a sibling subtree of the map's own
  // scroll area under the same panel root; only the panel root can find it.
  const panel = {
    querySelector: (selector) => (selector === '[data-conversation-tabs]' ? strip : null),
    parentElement: null,
  }
  const content = { querySelector: () => null, parentElement: panel }
  const savedParent = fakeRoot.parentElement
  fakeRoot.parentElement = content
  const row = {
    getAttribute: (name) => (name === 'data-chat-turn' ? '2' : null),
    parentElement: null,
    scrollIntoView: (options) => { landed.push(options) },
  }
  const savedQuerySelectorAll = document.querySelectorAll
  document.querySelectorAll = (selector) => (selector === '[data-chat-turn]' ? [row] : [])
  const openViewCalls = []
  const goPaged = []
  const goTree = view.Component({
    t,
    useProjection: () => outline,
    useChat: () => chat,
    useSession: () => ({}),
    sessionId: 's-go',
    openView: (...args) => { openViewCalls.push(args) },
    completeViewRequest: () => {},
    loadThrough: (seq) => { goPaged.push(seq); return Promise.resolve() },
  })
  pendingEffects.splice(0, pendingEffects.length)
  const go = collectByClass(goTree, 'dtm-go')
  if (go.length !== 3) throw new Error(`expected 3 go buttons on the go tree, got ${go.length}`)
  go[1].props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  if (goPaged.length !== 1 || goPaged[0] !== 20) {
    throw new Error(`go must page the destination turn first, got ${goPaged.join(',')}`)
  }
  if (clicked.length !== 1 || clicked[0] !== 'chat') {
    throw new Error(`go must click the host Chat tab once, got ${clicked.join(',')}`)
  }
  if (openViewCalls.length !== 0) {
    throw new Error(`go must not rely on the gated openView when the tab strip exists, got ${openViewCalls.length} call(s)`)
  }
  if (landed.length === 0 || landed[0].block !== 'start') {
    throw new Error(`go must land on the destination row after switching, got ${landed.length} landing(s)`)
  }

  // A shell that renders no tab strip keeps the legacy openView fallback.
  fakeRoot.parentElement = null
  const fallbackOpen = []
  const fallbackTree = view.Component({
    t,
    useProjection: () => outline,
    useChat: () => chat,
    useSession: () => ({}),
    sessionId: 's-go-fallback',
    openView: (...args) => { fallbackOpen.push(args) },
    completeViewRequest: () => {},
    loadThrough: () => Promise.resolve(),
  })
  pendingEffects.splice(0, pendingEffects.length)
  collectByClass(fallbackTree, 'dtm-go')[1].props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  if (fallbackOpen.length !== 1 || fallbackOpen[0][0] !== 'chat') {
    throw new Error(`without a tab strip go must fall back to openView('chat'), got ${JSON.stringify(fallbackOpen)}`)
  }
  fakeRoot.parentElement = savedParent
  document.querySelectorAll = savedQuerySelectorAll
}

// An empty session shows the empty hint rather than an empty list.
const empty = textOf(view.Component({
  t,
  useProjection: () => undefined,
  useChat: () => undefined,
  openView: () => {},
  loadThrough: () => Promise.resolve(),
}))
if (!empty.includes('还没有内容')) throw new Error('empty hint missing')

// The map now scrolls vertically, so the wheel needs no interception at all:
// the browser does the right thing. What is left to check is that nothing
// installs a wheel listener and that the restore parks the viewport at the
// newest row.
for (const effect of mountEffects) effect()
if (fakeRoot.listenerCount() !== 0) throw new Error('the vertical map must not install wheel listeners')

// The scroll-restore effect parks the map at the newest end (scrollHeight 1400
// minus clientHeight 900), which is where a reader lands on open.
if (fakeRoot.scrollTop !== 500) throw new Error(`map did not open at the newest row: ${fakeRoot.scrollTop}`)

// Scroll memory: a position the reader lands on must be saved and restored
// when the view remounts, which is what happens on every tab switch. The
// scroll handler lives on the viewport, which is the scrolling element.
fakeRoot.scrollTop = 210
/** Find the element carrying the scroll handler, wherever it sits in the tree. */
function findViewport(node) {
  if (node === null || node === undefined || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findViewport(child)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof node.type === 'function') return findViewport(node.type(node.props ?? {}))
  if (node.props !== undefined && typeof node.props.onScroll === 'function') return node
  return findViewport(node.children ?? [])
}
const viewport = findViewport(tree)
if (viewport === undefined) throw new Error('scroll handler not found')
if (viewport.props.className !== 'dtm-viewport') throw new Error('scroll handler is not on the viewport')
viewport.props.onScroll()

// Scrolling up past the loaded cards pages older turns in. This is the only
// place the window grows, so a reader who never scrolls up never pays for it.
const scrolledSeqs = []
const lazyTree = view.Component({
  t,
  useProjection: () => outline,
  // Turn 1 has no nodes yet, so it is the one that needs paging.
  useChat: () => ({ nodes: { get: () => undefined, values: () => [] }, locations: { getTurn: () => [] } }),
  useSession: () => ({}),
  sessionId: 's3',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: (seq) => { scrolledSeqs.push(seq); return Promise.resolve() },
})
pendingEffects.splice(0, pendingEffects.length)
const lazyViewport = findViewport(lazyTree)
if (lazyViewport === undefined) throw new Error('lazy viewport not found')
// Parked away from the top edge: nothing pages.
fakeRoot.scrollTop = 400
lazyViewport.props.onScroll()
if (scrolledSeqs.length !== 0) throw new Error(`paged while parked away from the edge: ${scrolledSeqs.join(',')}`)
// Reached the top edge: the oldest unloaded turn pages in, once.
fakeRoot.scrollTop = 0
lazyViewport.props.onScroll()
if (scrolledSeqs.length !== 1) throw new Error(`top edge did not page older turns: ${scrolledSeqs.length}`)
if (scrolledSeqs[0] !== outline[0].seq) throw new Error(`paged ${scrolledSeqs[0]}, expected ${outline[0].seq}`)
// Remounting the same session lands at the bottom again. Position is no longer
// remembered per session: the map grows at the bottom as the conversation
// continues, so a stored offset that meant "two rows up from the end" drifts into
// the middle over time. Opening at the newest turn is the one position that stays
// correct no matter how much was said since.
const remount = view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const remountEffects = pendingEffects.splice(0, pendingEffects.length)
fakeRoot.scrollTop = 0
for (const effect of remountEffects) effect()
if (fakeRoot.scrollTop !== 500) throw new Error(`remount did not land at the bottom: ${fakeRoot.scrollTop}`)

// A different session behaves the same way: every open is a fresh landing at the
// newest turn, with nothing inherited from the previous session.
const other = view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's2',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const otherEffects = pendingEffects.splice(0, pendingEffects.length)
fakeRoot.scrollTop = 0
for (const effect of otherEffects) effect()
if (fakeRoot.scrollTop !== 500) throw new Error(`a fresh session did not open at the newest end: ${fakeRoot.scrollTop}`)

// The regression behind "it opens at the top": the outline projection arrives
// asynchronously, so the first render has no cards, the empty branch renders
// no viewport, and the landing effect bails on a null ref. The effect must run
// again once cards exist. Modelled here by mounting with an empty outline (the
// ref is null, nothing to do), then re-rendering with turns.
const emptySession = view.Component({
  t,
  useProjection: () => [],
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's-empty-then-full',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const emptyEffects = pendingEffects.splice(0, pendingEffects.length)
fakeRoot.scrollTop = 0
for (const effect of emptyEffects) effect()
if (fakeRoot.scrollTop !== 0) throw new Error('an empty map must not scroll anywhere')
// Now the projection lands: the same session re-renders with cards and must
// jump to the newest row.
fakeRoot.scrollTop = 0
view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's-empty-then-full',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const landedEffects = pendingEffects.splice(0, pendingEffects.length)
for (const effect of landedEffects) effect()
if (fakeRoot.scrollTop !== 500) {
  throw new Error(`late-arriving cards did not land at the newest row: ${fakeRoot.scrollTop}`)
}

// A conversation that grows while the map is open must land on the *new* bottom,
// because the bottom is wherever the list ends and that end moved.
{
  const grown = Array.from({ length: 14 }, (_, i) => ({
    turn: i + 1,
    seq: (i + 1) * 10,
    prompt: 'p' + (i + 1),
    response: 'r' + (i + 1),
  }))
  fakeRoot.scrollHeight = 1400
  fakeRoot.clientHeight = 900
  fakeRoot.scrollTop = 500
  view.Component({
    t,
    useProjection: () => outline,
    useChat: () => chat,
    useSession: () => ({}),
    sessionId: 's-grown',
    openView: () => {},
    completeViewRequest: () => {},
    loadThrough: () => Promise.resolve(),
  })
  pendingEffects.splice(0, pendingEffects.length)
  // The list grows: the old bottom is now 500 short of the new one.
  fakeRoot.scrollHeight = 1900
  fakeRoot.scrollTop = 0
  view.Component({
    t,
    useProjection: () => grown,
    useChat: () => chat,
    useSession: () => ({}),
    sessionId: 's-grown',
    openView: () => {},
    completeViewRequest: () => {},
    loadThrough: () => Promise.resolve(),
  })
  const grownEffects = pendingEffects.splice(0, pendingEffects.length)
  for (const effect of grownEffects) effect()
  if (fakeRoot.scrollTop !== 1000) {
    throw new Error(`the landing did not follow the list's new end: ${fakeRoot.scrollTop}`)
  }
  fakeRoot.scrollHeight = 1400
}

// Landing happens once per mount, guarded by a ref so a new turn arriving while
// the reader is midway up the map does not yank them back to the bottom. That
// guard cannot be exercised here: this stub gives every `view.Component(...)`
// call a fresh `useRef`, so it cannot tell a re-render from a remount. The guard
// is one line and real React persists refs across renders, so it stays.


// Search: a matching turn is highlighted in place and the rest dim, rather
// than the non-matches being removed from the row.
const searchTree = view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
pendingEffects.splice(0, pendingEffects.length)

/** Collect every element with a given className. */
function collectByClass(node, className, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collectByClass(child, className, out)
    return out
  }
  if (typeof node.type === 'function') {
    collectByClass(node.type(node.props ?? {}), className, out)
    return out
  }
  const name = node.props === undefined ? '' : node.props.className
  if (typeof name === 'string' && name.split(' ').includes(className)) out.push(node)
  collectByClass(node.children ?? [], className, out)
  return out
}

// The panel exists as a sibling of the scroller, and it sticks once scrolled
// past. The sticky half is checked against the stylesheet below, since jsdom-free
// smoke cannot lay out a scroll container.
const panels = collectByClass(searchTree, 'dtm-search')
if (panels.length !== 1) throw new Error(`expected 1 search panel, got ${panels.length}`)
// The field and the fold toggle share one box, so the input is nested one level
// deeper than the panel itself.
const fieldBoxes = collectByClass(panels[0].children ?? [], 'dtm-search-field')
if (fieldBoxes.length !== 1) throw new Error(`expected 1 search field box, got ${fieldBoxes.length}`)
const searchInput = fieldBoxes[0].children.find((child) => child !== null && child !== undefined
  && child.type === 'input')
if (searchInput === undefined) throw new Error('search input missing')
// The fold toggle is a switch outside the search box, past a divider: same shape
// as the subagent switch in dsh-session-homepage (pill button, 24x14 track, 10px
// thumb, state on data-on). A switch shows its state as a thumb position plus a
// filled track, so it stays legible without reading the label.
const foldSwitches = collectByClass(panels[0].children ?? [], 'dtm-search-fold')
if (foldSwitches.length !== 1) throw new Error(`expected the fold switch beside the field, got ${foldSwitches.length}`)
const foldInField = collectByClass(fieldBoxes[0].children ?? [], 'dtm-search-fold')
if (foldInField.length !== 0) throw new Error('the fold switch must not sit inside the search box')
const foldSwitch = foldSwitches[0]
if (foldSwitch.type !== 'button') throw new Error(`fold control must be a button, got ${foldSwitch.type}`)
if (foldSwitch.props.role !== 'switch') throw new Error(`fold control must be role=switch, got ${foldSwitch.props.role}`)
if (foldSwitch.props['data-on'] !== 'true') throw new Error('a folded map must render data-on=true')
// The drawn switch: a track holding a thumb. Without both there is no visible
// on/off position.
const tracks = collectByClass(foldSwitch.children ?? [], 'dtm-search-fold-track')
if (tracks.length !== 1) throw new Error(`expected 1 switch track, got ${tracks.length}`)
const thumbs = collectByClass(tracks[0].children ?? [], 'dtm-search-fold-thumb')
if (thumbs.length !== 1) throw new Error(`expected 1 switch thumb, got ${thumbs.length}`)
const dividers = collectByClass(panels[0].children ?? [], 'dtm-search-divider')
if (dividers.length !== 1) throw new Error(`expected 1 divider, got ${dividers.length}`)
const icon = collectByClass(fieldBoxes[0].children ?? [], 'dtm-search-icon')
if (icon.length !== 1) throw new Error(`expected the magnifier inside the search box, got ${icon.length}`)
// The controls live inside the search box, not loose in the bar.
const stepInField = collectByClass(fieldBoxes[0].children ?? [], 'dtm-search-step')
if (stepInField.length !== 2) throw new Error(`expected 2 step buttons inside the box, got ${stepInField.length}`)
const clearInField = collectByClass(fieldBoxes[0].children ?? [], 'dtm-search-clear')
if (clearInField.length !== 1) throw new Error(`expected the clear button inside the box, got ${clearInField.length}`)
// A search-typed field would get Chromium's own clear button, giving the panel
// two × controls. The plugin draws its own, so the field must be plain text.
if (searchInput.props.type !== 'text') throw new Error(`search input must be text, got ${searchInput.props.type}`)
// Exactly one clear control in the panel once there is something to clear.
searchState.query = 'x'
const clearing = view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
pendingEffects.splice(0, pendingEffects.length)
const clears = collectByClass(clearing, 'dtm-search-clear')
if (clears.length !== 1) throw new Error(`expected 1 clear button, got ${clears.length}`)
searchState.query = ''

// The panel must keep its width while a search runs. It used to size itself to
// its contents, so the count and the step buttons appearing made the box grow
// under the caret — the "length jumps" the reader reported.
const idleControls = collectByClass(searchTree, 'dtm-search-step')
  .concat(collectByClass(searchTree, 'dtm-search-clear'))
if (idleControls.length !== 3) {
  throw new Error(`idle panel must still render its 3 controls, got ${idleControls.length}`)
}
for (const control of idleControls) {
  if (control.props.style?.visibility !== 'hidden') {
    throw new Error('idle controls must be hidden but still hold their space')
  }
}
// With a query the clear button becomes visible again; the count appears in its
// reserved cell. (The step buttons need hits to show, which is checked further
// down with a query that matches.)
const liveClear = collectByClass(clearing, 'dtm-search-clear')
if (liveClear.length !== 1) throw new Error('the live panel must render its clear button')
if (liveClear[0].props.style?.visibility === 'hidden') {
  throw new Error('the clear button must be visible while a search is running')
}

// No query: every card is normal, nothing is dimmed or highlighted.
if (collectByClass(searchTree, 'dtm-card-dim').length !== 0) throw new Error('cards dimmed without a query')
if (collectByClass(searchTree, 'dtm-card-hit').length !== 0) throw new Error('cards highlighted without a query')

// With a query, the matching card is highlighted. Folding is on by default, so
// the non-matching turns are folded away.
searchState.query = '完整回答'
searchState.folded = true
const typed = view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
pendingEffects.splice(0, pendingEffects.length)
const hits = collectByClass(typed, 'dtm-card-hit')
if (hits.length !== 1) throw new Error(`expected 1 highlighted card, got ${hits.length}`)
// Of the three turns only turn 1 matches, so one card survives.
const foldedCards = collectByClass(typed, 'dtm-card')
if (foldedCards.length !== 1) {
  throw new Error(`folding must keep only the hit, got ${foldedCards.length} cards`)
}
// The surviving card is the hit, so nothing is dimmed.
const dims = collectByClass(typed, 'dtm-card-dim')
if (dims.length !== 0) throw new Error(`expected 0 dimmed cards, got ${dims.length}`)
// The count reads off the same set: first hit of one.
if (!textOf(typed).includes('1 / 1')) throw new Error('hit position missing')

// With folding off, every card stays and the misses dim around the hit.
searchState.folded = false
const unfolded = view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
pendingEffects.splice(0, pendingEffects.length)
if (collectByClass(unfolded, 'dtm-card').length !== 3) {
  throw new Error('unfolded search must keep every card')
}
if (collectByClass(unfolded, 'dtm-card-dim').length !== 2) {
  throw new Error('unfolded search must dim the two misses')
}
// The switch has to reflect the state, not just exist: with folding off it reads
// data-on=false and aria-checked=false, so the track and the thumb both move.
const offSwitches = collectByClass(unfolded, 'dtm-search-fold')
if (offSwitches.length !== 1) throw new Error('the unfolded map must still render its switch')
if (offSwitches[0].props['data-on'] !== 'false') throw new Error('an unfolded map must render data-on=false')
if (offSwitches[0].props['aria-checked'] !== 'false') throw new Error('an unfolded map must be aria-checked=false')
// Toggling it must be remembered globally, not just for this session: the effect
// that runs on the fold value writes the preference, and the initializer reads
// it back. A reader who prefers the full map should not re-toggle it in every
// conversation.
searchState.folded = false
const persistTree = view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const persistEffects = pendingEffects.splice(0, pendingEffects.length)
for (const effect of persistEffects) effect()
if (localStorage.getItem('dsh-turn-map:folded') !== '0') {
  throw new Error('the fold preference must be written when toggled off')
}
// A later render (a different session) reads that stored choice back.
searchState.folded = true
view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 'other-session',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
pendingEffects.splice(0, pendingEffects.length)
if (foldState.seen !== false) {
  throw new Error(`the stored fold preference must be read on mount, saw ${foldState.seen}`)
}
// And folded on writes '1', so the preference round-trips both ways.
searchState.folded = true
view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
const onEffects = pendingEffects.splice(0, pendingEffects.length)
for (const effect of onEffects) effect()
if (localStorage.getItem('dsh-turn-map:folded') !== '1') {
  throw new Error('the fold preference must be written when toggled on')
}
searchState.folded = true

// A query that matches nothing dims every card instead of emptying the map.
searchState.query = 'zzz-not-present'
const none = view.Component({
  t,
  useProjection: () => outline,
  useChat: () => chat,
  useSession: () => ({}),
  sessionId: 's1',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
pendingEffects.splice(0, pendingEffects.length)
if (collectByClass(none, 'dtm-card-hit').length !== 0) throw new Error('a miss highlighted a card')
if (collectByClass(none, 'dtm-card-dim').length !== 3) throw new Error('a miss must dim every card')
if (collectByClass(none, 'dtm-card').length !== 3) throw new Error('a miss must not remove cards')
searchState.query = ''

// The regression that broke search: a turn whose nodes are not paged in yet
// renders the outline preview, but its full text is empty. Searching only the
// full text therefore found nothing on those cards, so a query that visibly
// appears on screen reported no matches. The search must match what the card
// shows.
const previewOutline = [
  { turn: 1, seq: 10, prompt: '预览里的独特词 zebra', response: '回答预览 quokka' },
  { turn: 2, seq: 20, prompt: '另一轮', response: '另一个回答' },
]
const unloadedChat = {
  nodes: { get: () => undefined, values: () => [] },
  locations: { getTurn: () => [] },
}
for (const [needleText, expectHits] of [['zebra', 1], ['quokka', 1], ['另一轮', 1], ['nothing-here', 0]]) {
  searchState.query = needleText
  const tree = view.Component({
    t,
    useProjection: () => previewOutline,
    useChat: () => unloadedChat,
    useSession: () => ({}),
    sessionId: 's5',
    openView: () => {},
    completeViewRequest: () => {},
    loadThrough: () => Promise.resolve(),
  })
  pendingEffects.splice(0, pendingEffects.length)
  const found = collectByClass(tree, 'dtm-card-hit').length
  if (found !== expectHits) {
    throw new Error(`search "${needleText}" on preview-only cards hit ${found}, expected ${expectHits}`)
  }
}
searchState.query = ''

const snakeOutline = Array.from({ length: 10 }, (_, i) => ({
  turn: i + 1,
  seq: (i + 1) * 10,
  prompt: 'p' + (i + 1),
  response: 'r' + (i + 1),
}))
const snakeChat = {
  nodes: { get: () => undefined, values: () => [] },
  locations: { getTurn: () => [] },
}
const snakeTree = view.Component({
  t,
  useProjection: () => snakeOutline,
  useChat: () => snakeChat,
  useSession: () => ({}),
  sessionId: 's4',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
})
pendingEffects.splice(0, pendingEffects.length)
const rows = collectByClass(snakeTree, 'dtm-row')
if (rows.length !== 3) throw new Error(`expected 3 rows for 10 turns, got ${rows.length}`)
// Every row runs the same way now: no row is reversed.
for (const row of rows) {
  if (row.props.className !== 'dtm-row') {
    throw new Error(`every row must run left to right, got "${row.props.className}"`)
  }
}
// Row sizes: 4, 4, 2. Count cards, not gaps.
const rowCardCounts = rows.map((row) => collectByClass(row.children, 'dtm-card').length
  + (row.children ?? []).filter((child) => child !== null && child !== undefined
    && typeof child === 'object' && typeof child.props?.className === 'string'
    && child.props.className.split(' ').includes('dtm-card')).length)
if (rowCardCounts[0] !== 4 || rowCardCounts[1] !== 4 || rowCardCounts[2] !== 2) {
  throw new Error(`unexpected row sizes: ${rowCardCounts.join('/')}`)
}
// Three gaps in each full row, one in the last (two cards), none after a row's
// final card.
const gapCounts = rows.map((row) => collectByClass(row.children, 'dtm-gap').length
  + (row.children ?? []).filter((child) => child !== null && child !== undefined
    && typeof child === 'object' && typeof child.props?.className === 'string'
    && child.props.className.split(' ').includes('dtm-gap')).length)
if (gapCounts[0] !== 3 || gapCounts[1] !== 3 || gapCounts[2] !== 1) {
  throw new Error(`unexpected gap counts: ${gapCounts.join('/')}`)
}
// A bridge between rows only: two for three rows, each carrying the path and
// arrowhead the layout effect fills in.
const bridges = collectByClass(snakeTree, 'dtm-bridge')
if (bridges.length !== 2) {
  throw new Error(`expected 2 row bridges, got ${bridges.length}`)
}
for (const bridge of bridges) {
  if (bridge.type !== 'svg') throw new Error('a bridge must be an svg')
  const path = collectByClass(bridge.children, 'dtm-bridge-path')
  const head = collectByClass(bridge.children, 'dtm-bridge-head')
  if (path.length !== 1) throw new Error('a bridge must carry exactly one path')
  if (head.length !== 1) throw new Error('a bridge must carry exactly one arrowhead')
}
// The whole map is one column, not a horizontal strip.
const list = collectByClass(snakeTree, 'dtm-list')
if (list.length !== 1) throw new Error('expected one list container')

// The row length must follow the measured width, not stay at four. Grouping by a
// fixed four while the stylesheet had already narrowed to one column put four
// full-width cards in a single row and clipped all but the first.
for (const [width, expectedColumns, expectedRows] of [
  [1280, 4, 3],
  [1000, 3, 4],
  [800, 2, 5],
  [420, 1, 10],
]) {
  layoutState.width = width
  const tree = view.Component({
    t,
    useProjection: () => snakeOutline,
    useChat: () => snakeChat,
    useSession: () => ({}),
    sessionId: 's-cols-' + width,
    openView: () => {},
    completeViewRequest: () => {},
    loadThrough: () => Promise.resolve(),
  })
  pendingEffects.splice(0, pendingEffects.length)
  const counted = collectByClass(tree, 'dtm-row')
  if (counted.length !== expectedRows) {
    throw new Error(`width ${width}: expected ${expectedRows} rows, got ${counted.length}`)
  }
  // The stylesheet's column count has to come from the same measurement, as an
  // inline custom property. A media query would measure the viewport instead,
  // so a map narrowed by the sidebar would be grouped two per row while the
  // stylesheet still sized each card to a quarter of the line, bunching the
  // cards against the left edge.
  const rowList = collectByClass(tree, 'dtm-list')
  if (rowList.length !== 1) throw new Error(`width ${width}: expected one list container`)
  const declared = rowList[0].props?.style?.['--dtm-columns']
  if (declared !== String(expectedColumns)) {
    throw new Error(`width ${width}: list declares ${declared} columns, expected ${expectedColumns}`)
  }
  const gap = rowList[0].props?.style?.['--dtm-gap']
  const expectedGap = expectedColumns <= 1 ? '16px' : '28px'
  if (gap !== expectedGap) {
    throw new Error(`width ${width}: list declares gap ${gap}, expected ${expectedGap}`)
  }
  // Every row but the last holds exactly the column count; the last holds the
  // remainder.
  const firstRowCards = collectByClass(counted[0].children, 'dtm-card').length
    + (counted[0].children ?? []).filter((child) => child !== null && child !== undefined
      && typeof child === 'object' && typeof child.props?.className === 'string'
      && child.props.className.split(' ').includes('dtm-card')).length
  if (firstRowCards !== expectedColumns) {
    throw new Error(`width ${width}: expected ${expectedColumns} cards in row 1, got ${firstRowCards}`)
  }
}
layoutState.width = 1280

// Search navigation: stepping through hits, the position readout, and the
// reveal scroll. Three turns all matching "提问" gives three hits to walk.
const navOutline = [
  { turn: 1, seq: 10, prompt: '提问一', response: '回答一' },
  { turn: 2, seq: 20, prompt: '提问二', response: '回答二' },
  { turn: 3, seq: 30, prompt: '提问三', response: '回答三' },
]
const navChat = {
  nodes: { get: () => undefined, values: () => [] },
  locations: { getTurn: () => [] },
}
const navProps = {
  t,
  useProjection: () => navOutline,
  useChat: () => navChat,
  useSession: () => ({}),
  sessionId: 's-nav',
  openView: () => {},
  completeViewRequest: () => {},
  loadThrough: () => Promise.resolve(),
}
searchState.query = '提问'
searchState.folded = false
searchState.cursor = 0
const navTree = view.Component(navProps)
const navEffects = pendingEffects.splice(0, pendingEffects.length)
// All three match, so all three are hits and none are dimmed.
if (collectByClass(navTree, 'dtm-card-hit').length !== 3) {
  throw new Error('every matching turn must be a hit')
}
if (collectByClass(navTree, 'dtm-card-dim').length !== 0) {
  throw new Error('no card may dim when all of them match')
}
// The readout starts at the first hit.
if (!textOf(navTree).includes('1 / 3')) throw new Error('hit readout must start at 1 / 3')
// Exactly one card carries the current ring, and it is the first turn's.
const currentCards = collectByClass(navTree, 'dtm-card-current')
if (currentCards.length !== 1) throw new Error(`expected 1 current card, got ${currentCards.length}`)
if (currentCards[0].props['data-dtm-turn'] !== 1) throw new Error('the cursor must start on turn 1')

// Stepping forward moves the ring and the readout to the second hit.
searchState.cursor = 1
const stepped = view.Component(navProps)
pendingEffects.splice(0, pendingEffects.length)
if (!textOf(stepped).includes('2 / 3')) throw new Error('stepping must advance the readout')
const steppedCurrent = collectByClass(stepped, 'dtm-card-current')
if (steppedCurrent.length !== 1 || steppedCurrent[0].props['data-dtm-turn'] !== 2) {
  throw new Error('stepping must move the ring to the second hit')
}

// The reveal effect runs on a frame and centres the hit. The fake root has a
// querySelector returning a card with a known position.
//
// This is the regression that mattered: the reveal used to write scrollTop on
// the view's own box, which has no definite height to overflow, so the map never
// moved and the ↑/↓ buttons only moved the highlight. The stub now gives the
// scroller a scrollable ancestor and asserts that is the box that moved.
let queried = null
// The card sits 700px into the scroller's content, so its viewport-relative box
// moves with the scroll position — the same relationship a real browser
// reports, and the reason the reveal can use rectangles instead of offsetTop.
const CARD_CONTENT_TOP = 700
// The outer box is the one that actually scrolls, mirroring the host: the view's
// own viewport reports equal scroll and client heights, so it cannot scroll.
const outerScroller = createFakeNode()
outerScroller.scrollHeight = 1400
outerScroller.clientHeight = 900
outerScroller.scrollTop = 0
outerScroller.getBoundingClientRect = () => ({ top: 0, height: 900 })
fakeRoot.parentElement = outerScroller
// Pretend the viewport cannot scroll, so `scrollportOf` walks up to the outer
// box — exactly the layout the probe measured in the real app.
fakeRoot.scrollHeight = 900
fakeRoot.clientHeight = 900
fakeRoot.scrollTop = 0
fakeRoot.querySelector = (selector) => {
  queried = selector
  // The card's viewport position tracks the box that actually scrolls.
  return {
    getBoundingClientRect: () => ({ top: CARD_CONTENT_TOP - outerScroller.scrollTop, height: 276 }),
  }
}
fakeRoot.getBoundingClientRect = () => ({ top: 0, height: 900 })
searchState.cursor = 1
const revealTree = view.Component(navProps)
const revealEffects = pendingEffects.splice(0, pendingEffects.length)
// The reveal effect is the second one registered (restore, reveal, cursor).
for (const effect of revealEffects) effect()
pumpFrames()
if (queried !== '[data-dtm-turn="2"]') throw new Error(`reveal queried ${queried}`)
// Centred: 700 - (900 - 276) / 2 = 388, and the move must land on the box that
// actually scrolls.
if (outerScroller.scrollTop !== 388) {
  throw new Error(`reveal scrolled the outer box to ${outerScroller.scrollTop}, expected 388`)
}
if (fakeRoot.scrollTop !== 0) {
  throw new Error(`reveal must not write the non-scrolling viewport (got ${fakeRoot.scrollTop})`)
}

// The landing on open has the same bug the reveal had: it used to write
// scrollTop on the view's own viewport, which cannot scroll in the host, so the
// map stayed at the top. It must resolve the same real scroller. This is the
// "sometimes the map opens at the top" report.
{
  outerScroller.scrollHeight = 2000
  outerScroller.clientHeight = 900
  outerScroller.scrollTop = 0
  fakeRoot.scrollTop = 0
  // Park the query so the reveal effect stays out of the way: only the landing
  // writes the position here.
  const parkedQuery = searchState.query
  searchState.query = ''
  const landTree = view.Component(navProps)
  const landEffects = pendingEffects.splice(0, pendingEffects.length)
  for (const effect of landEffects) effect()
  pumpFrames()
  searchState.query = parkedQuery
  if (outerScroller.scrollTop !== 1100) {
    throw new Error(`the landing wrote ${outerScroller.scrollTop} to the outer box, expected 1100`)
  }
  if (fakeRoot.scrollTop !== 0) {
    throw new Error(`the landing must not write the non-scrolling viewport (got ${fakeRoot.scrollTop})`)
  }
  outerScroller.scrollHeight = 1400
  outerScroller.scrollTop = 0
  fakeRoot.scrollTop = 0
}

// Stepping wraps at the end rather than dead-ending.
searchState.cursor = 2
const lastTree = view.Component(navProps)
pendingEffects.splice(0, pendingEffects.length)
if (!textOf(lastTree).includes('3 / 3')) throw new Error('the last hit must read 3 / 3')

searchState.query = ''
searchState.cursor = 0

// The panel must survive being scrolled past. It is a flex child of the root,
// so a sticky panel needs `position: sticky` and a `top` anchor; without either
// it scrolls away with the cards and the search box is unreachable on a session
// that opens at its newest turn.
const searchRule = loadedStyles.get('dsh-turn-map/map.css')
if (searchRule === undefined) throw new Error('stylesheet missing')
// Strip comments first: the rule's own explanation mentions the offsets, and a
// plain regex over the block would read that prose as declarations.
const withoutComments = searchRule.replace(/\/\*[\s\S]*?\*\//g, '')
const panelStart = withoutComments.indexOf('.dtm-search {')
if (panelStart < 0) throw new Error('.dtm-search rule missing')
const panelBlock = withoutComments.slice(panelStart)
const panelDecls = panelBlock.slice(0, panelBlock.indexOf('}'))
if (!/position:\s*sticky/.test(panelDecls)) throw new Error('search panel is not sticky')
if (!/z-index:\s*\d/.test(panelDecls)) throw new Error('sticky panel must sit above the cards')
// Exactly one top declaration, and it must match the resting margin: a panel
// that catches at a different height than it rests at visibly jumps the moment
// it pins, which reads as a glitch rather than as a pin.
const tops = panelDecls.match(/(?:^|[;\s])top:\s*[^;]+/g) ?? []
if (tops.length !== 1) throw new Error(`expected one top declaration, got ${tops.length}`)
const topValue = tops[0].trim().replace(/^top:\s*/, '').trim()
const margins = panelDecls.match(/(?:^|[;\s])margin:\s*[^;]+/g) ?? []
if (margins.length !== 1) throw new Error(`expected one margin declaration, got ${margins.length}`)
const marginTop = margins[0].trim().replace(/^margin:\s*/, '').trim().split(/\s+/)[0]
if (topValue !== marginTop) {
  throw new Error(`sticky top is ${topValue} but the resting margin-top is ${marginTop}; the panel would jump when it pins`)
}
// Some breathing room over the panel's head is the point of matching them.
if (/^0(px)?$/.test(topValue)) throw new Error('sticky panel is flush against the edge, no breathing room')

// The three rounded boxes of the bar — the panel, the search box and the switch
// — must turn the same corners and stand the same height. Three unrelated radii
// and heights read as three widgets stacked together, which is exactly what the
// reader objected to.
function ruleBody(selector) {
  const start = withoutComments.indexOf(selector)
  if (start < 0) throw new Error(`${selector} rule missing`)
  const body = withoutComments.slice(start)
  return body.slice(body.indexOf('{') + 1, body.indexOf('}'))
}
const fieldDecls = ruleBody('.dtm-search-field {')
const foldDecls = ruleBody('.dtm-search-fold {')
const radiusOf = (decls) => {
  const hit = decls.match(/(?:^|[;\s])border-radius:\s*([^;]+)/)
  return hit === null ? null : hit[1].trim()
}
const panelRadius = radiusOf(panelDecls)
const fieldRadius = radiusOf(fieldDecls)
const foldRadius = radiusOf(foldDecls)
if (panelRadius !== 'var(--dtm-radius)') throw new Error(`panel radius is ${panelRadius}, expected the shared token`)
if (fieldRadius !== panelRadius) throw new Error(`search box radius ${fieldRadius} differs from the panel's ${panelRadius}`)
if (foldRadius !== panelRadius) throw new Error(`switch radius ${foldRadius} differs from the panel's ${panelRadius}`)
// The switch must be exactly as tall as the field: a shorter capsule beside a
// taller box is the "each part its own size" look this is meant to avoid.
const fieldHeight = fieldDecls.match(/(?:^|[;\s])height:\s*([^;]+)/)
const foldHeight = foldDecls.match(/(?:^|[;\s])height:\s*([^;]+)/)
if (fieldHeight === null || foldHeight === null) throw new Error('field and switch both need a height')
if (fieldHeight[1].trim() !== foldHeight[1].trim()) {
  throw new Error(`switch height ${foldHeight[1].trim()} differs from the field's ${fieldHeight[1].trim()}`)
}
if (fieldHeight[1].trim() !== 'var(--dtm-control-height)') {
  throw new Error('the shared control height token is not used by the field')
}
// The tokens themselves must be declared once, on the root.
const rootDecls = ruleBody('.dtm-root {')
if (!/--dtm-radius:\s*\d+px/.test(rootDecls)) throw new Error('--dtm-radius is not declared on the root')
if (!/--dtm-control-height:\s*\d+px/.test(rootDecls)) throw new Error('--dtm-control-height is not declared on the root')

console.log('smoke ok')
console.log('  effects:', effects.join(' | '))
console.log('  slots:', registered.join(', '))
console.log('  order:', view.options.order)
console.log('  rendered chars:', rendered.length)
console.log('  search: panel outside the scroller, sticky at the resting margin, idle state clean')
console.log('  surface: composer hidden while the map shows, mark survives a shared container')
console.log('  rows: every row runs left to right, bridge between rows')
console.log('  columns: 4 / 3 / 2 / 1 follow the measured width')
console.log('  scroll: lands on the real scroller at the newest row, no remembered offset')
console.log('  nav: hit cursor, position readout, reveal scrolls the real scroller')
console.log('  fold: switch beside the field, state on data-on, choice remembered')
console.log('  shape: panel, field and switch share one radius and one height')

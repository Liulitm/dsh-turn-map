/**
 * dsh-turn-map — client half.
 *
 * A linear map of the current Session: one card per Turn, ascending, each
 * showing the turn number, the prompt that opened it, and the assistant's
 * final answer in a scrollable body. Every card carries a "go" action that
 * leaves the map, selects the host's Chat tab, and lands on that Turn's row.
 *
 * Data comes from the `turnOutline` projection (turn, seq, bounded previews)
 * plus the Chat target's node store for full answer text. Subscribing to the
 * Chat target activates it for the rest of the Session's lifetime, which is
 * what lets the map read complete answers while the map tab is selected.
 *
 * The landing itself is a DOM-level alignment: the Chat view keeps its own
 * turn-rail navigation private, so the map scrolls the row into place and
 * then reports a scroll so the Chat reading state stops following the tail.
 */

window.__ModuleLoader__.load({
  id: 'dsh-turn-map',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dshTurnMap'
    const VIEW_ID = 'turn-map'
    const CHAT_VIEW_ID = 'chat'
    const STYLE_ID = 'dsh-turn-map/map.css'
    /** Where the "hits only" preference lives. Global, not per session. */
    const FOLDED_KEY = 'dsh-turn-map:folded'
    /** Attribute the Chat flow stamps on every rendered Turn row. */
    const TURN_ATTR = 'data-chat-turn'
    /** Attribute the host stamps on the conversation's View tab strip. */
    const TABS_ATTR = 'data-conversation-tabs'
    /** Offset the Chat rail uses when it aligns a Turn under the top edge. */
    const LANDING_OFFSET = 24
    /** How long the landing keeps looking for the row after a view switch. */
    const LANDING_TIMEOUT_MS = 6000
    const LANDING_POLL_MS = 60
    /** How many frames the scroll restore waits for the cards to be laid out. */
    const SCROLL_RESTORE_LIMIT = 30
    /** How close to the top edge the viewport must be before older turns page in. */
    const SCROLL_LOAD_MARGIN_PX = 200
    /**
     * How many cards fit in one row at a given width.
     *
     * The stylesheet picks the column count with media queries, and the view has
     * to slice the turns into rows of that same size — a row holding more cards
     * than the stylesheet has columns puts several full-width cards side by side
     * and clips the extras. So the thresholds live in both places and must stay
     * in step; this is the view's copy.
     * @param width - the list's content width in pixels, or a negative number
     *   before the first measurement.
     * @returns the number of cards per row.
     */
    function columnsForWidth(width) {
      // Unmeasured: assume the widest layout, which is what the stylesheet does
      // at full width, so the first frame is not laid out narrower than the
      // cards that are about to be sized.
      if (width < 0) return 4
      if (width <= 480) return 1
      if (width <= 820) return 2
      if (width <= 1100) return 3
      return 4
    }

    /**
     * The gap between two cards in a row, for a given column count.
     *
     * One column means the rows are stacked vertically, where the horizontal
     * gap is dead space; it is narrowed so the single card gets the width back.
     *
     * @param columns - cards per row.
     * @returns a CSS length.
     */
    function gapForColumns(columns) {
      return columns <= 1 ? '16px' : '28px'
    }

    /**
     * Read the "hits only" preference.
     *
     * Global on purpose: the choice is about how the reader likes to search a
     * map, not about one conversation. Missing or unreadable storage falls back
     * to folded, which is the useful default for a long session.
     *
     * @returns whether non-matching turns fold away during a search.
     */
    function readFoldedPreference() {
      try {
        const raw = window.localStorage.getItem(FOLDED_KEY)
        if (raw === null) return true
        return raw !== '0'
      } catch {
        return true
      }
    }

    /**
     * Store the "hits only" preference for every session.
     * @param folded - the new preference.
     */
    function writeFoldedPreference(folded) {
      try {
        window.localStorage.setItem(FOLDED_KEY, folded ? '1' : '0')
      } catch {
        // Storage disabled: the toggle still works for this visit.
      }
    }

    /** Corner radius of a row-to-row bridge, in pixels. */
    const BRIDGE_RADIUS = 12
    /** Where the horizontal run sits inside the bridge's height. */
    const BRIDGE_RUN_Y = 30
    /** Where the drop ends, leaving room for the arrowhead above the next row. */
    const BRIDGE_DROP_END = 52
    /** Arrowhead dimensions, sized to match the row-to-row gaps' arrows. */
    const BRIDGE_HEAD_W = 10
    const BRIDGE_HEAD_H = 8

    /**
     * Attribute the map stamps on the conversation scroll container while it is
     * the active view. The stylesheet keys off it to hide the composer, which is
     * a sibling of the view and therefore out of reach from the view's own tree.
     */
    const SURFACE_ATTR = 'data-dtm-surface'

    /**
     * How many mounted maps currently claim each scroll container.
     *
     * A split pane can show the same conversation twice, and each map marks the
     * same container. Reference counting keeps the flag until the last one
     * unmounts; a plain set/remove pair would let the first unmount strip it
     * while the other map is still on screen, and the composer would reappear
     * under it.
     */
    const surfaceMarks = new WeakMap()

    /** Copy for the map; Chinese is the key-set source of truth. */
    const zh = {
      'view.label': '地图',
      'map.empty': '这个会话还没有内容。发一条消息后，这里会出现对应的卡片。',
      'map.turn': '第 {n} 轮',
      'map.prompt.empty': '（这一轮没有文字提问）',
      'map.answer.empty': '（还没有回答）',
      'map.go': '前往',
      'map.go.title': '在对话中打开这一轮',
      'map.search.placeholder': '搜索提问和回答',
      'map.search.count': '{n} 条命中',
      'map.search.clear': '清除搜索',
      'map.search.prev': '上一处',
      'map.search.next': '下一处',
      'map.search.fold': '只显示命中',
      'map.search.fold.title': '把没有命中的轮次折叠起来，清空搜索后恢复',
      'map.search.hits': '{n} / {total}',
    }

    const en = {
      'view.label': 'Map',
      'map.empty': 'This session has no content yet. Send a message and its card appears here.',
      'map.turn': 'Turn {n}',
      'map.prompt.empty': '(no text prompt in this turn)',
      'map.answer.empty': '(no answer yet)',
      'map.go': 'Go',
      'map.go.title': 'Open this turn in the conversation',
      'map.search.placeholder': 'Search prompts and answers',
      'map.search.count': '{n} matched',
      'map.search.clear': 'Clear search',
      'map.search.prev': 'Previous',
      'map.search.next': 'Next',
      'map.search.fold': 'Hits only',
      'map.search.fold.title': 'Fold away turns that do not match; clearing the search restores them',
      'map.search.hits': '{n} / {total}',
    }

    const CSS = `
.dtm-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  font-family: inherit;
  color: var(--dsh-text-primary, #1a1a1a);
  /* One radius and one control height for the whole bar. The panel, the search
     box and the switch are three nested rounded boxes; if each picked its own
     radius they read as three unrelated widgets stacked together. They also
     share a height, so the switch's capsule is exactly as tall as the field and
     the whole bar reads as one strip rather than as parts of different sizes. */
  --dtm-radius: 12px;
  --dtm-control-height: 30px;
}
/* The panel keeps its place at the top of the map, and sticks there once the
   reader scrolls past it. Without this it scrolls away with the cards, and
   since a session opens on its newest turn the search box is off screen the
   moment the map is opened — you had to scroll all the way back up to reach it.

   The top offset equals the resting margin above the panel, so it catches at
   the exact height it already sits at and never travels a pixel. That keeps the
   same 18px of breathing room over its head while stuck, instead of snapping
   flush against the scroller's edge. Cards do pass through that strip, but a
   flush top only trades the gap for a different tell: the panel would visibly
   jump up 18px the moment it caught.

   The scroller here is the host's [data-conversation-scroll] box, not the
   viewport below: the view's own scroller has no definite height to overflow,
   so the outer box scrolls and the panel rides it. Sticky resolves against
   whichever ancestor actually scrolls, so this works either way. */
.dtm-search {
  display: flex;
  flex: none;
  align-items: center;
  /* One fixed width, always. The panel used to size itself to its contents, so
     it grew the moment a query turned the count and the step buttons on — the
     box visibly jumped under the caret while the reader was typing. */
  width: 470px;
  max-width: calc(100% - 40px);
  height: 40px;
  box-sizing: border-box;
  /* The resting gap above the panel; the top offset below repeats it on purpose. */
  margin: 18px 0 0 20px;
  padding: 0 12px;
  border: 1px solid var(--dsh-border-subtle, rgba(0, 0, 0, 0.12));
  border-radius: var(--dtm-radius);
  background: var(--dsh-surface-raised, #ffffff);
  box-shadow: 0 4px 14px rgba(33, 48, 67, 0.16);
  position: sticky;
  /* Same as the margin above: the panel catches where it already rests, so it
     keeps its breathing room and does not jump when it pins. */
  top: 18px;
  /* Above the cards, so they pass underneath instead of over the panel. */
  z-index: 2;
}
/* The search box proper: icon, field, count and the three controls, all inside
   one bordered pill. The fold toggle sits outside it, past the divider. */
.dtm-search-field {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 2px;
  min-width: 0;
  height: var(--dtm-control-height);
  box-sizing: border-box;
  padding: 0 4px 0 8px;
  border: 1px solid var(--dsh-border-subtle, rgba(0, 0, 0, 0.12));
  border-radius: var(--dtm-radius);
  background: var(--dsh-surface-sunken, rgba(0, 0, 0, 0.02));
}
.dtm-search-field:focus-within {
  border-color: var(--dsh-accent-soft, rgba(36, 123, 191, 0.28));
}
.dtm-search-icon {
  flex: none;
  width: 15px;
  height: 15px;
  margin-right: 6px;
  color: var(--dsh-text-secondary, #5b6472);
  opacity: 0.8;
}
/* A search-typed field gets a native clear button in Chromium, which showed
   up next to the one this plugin draws. The custom button is the only clear
   control, so the UA one is removed. */
.dtm-search input::-webkit-search-cancel-button,
.dtm-search input::-webkit-search-decoration {
  -webkit-appearance: none;
  appearance: none;
}
.dtm-search input {
  /* Fills whatever the fixed width leaves for it, so the field is the same size
     before and during a search. */
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 13px;
  line-height: 24px;
  height: 24px;
  padding: 0;
  outline: none;
}
.dtm-search input::placeholder {
  color: var(--dsh-text-secondary, #5b6472);
  opacity: 0.7;
}
/* Reserve the count's space even when it is empty, so nothing shifts as matches
   come and go. */
.dtm-search-count {
  flex: none;
  min-width: 44px;
  color: var(--dsh-text-secondary, #5b6472);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-align: right;
}
/* The three controls keep their cells when idle, hidden with visibility rather
   than unmounted: that is what stops the row from reflowing as a search starts
   and stops. */
.dtm-search-step,
.dtm-search-clear {
  flex: none;
  display: grid;
  width: 22px;
  height: 22px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsh-text-secondary, #5b6472);
  font-family: inherit;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
.dtm-search-clear {
  border-radius: 50%;
  font-size: 15px;
}
.dtm-search-step:hover,
.dtm-search-clear:hover {
  background: var(--dsh-surface-hover, rgba(0, 0, 0, 0.06));
}
.dtm-search-step:focus-visible,
.dtm-search-clear:focus-visible {
  outline: 2px solid var(--dsh-accent, #247bbf);
  outline-offset: 1px;
}
/* The divider: a hairline between the search box and the toggle, so the two read
   as separate regions of one bar rather than one long run of controls. */
.dtm-search-divider {
  flex: none;
  width: 1px;
  height: 22px;
  margin: 0 12px;
  background: var(--dsh-border-subtle, rgba(0, 0, 0, 0.12));
}
/* The fold switch. Same shape as dsh-session-homepage's subagent switch: a pill
   button with a 24x14 track and a 10px thumb, and only the track changes state —
   the button itself keeps its frame. Copied rather than invented so the two
   plugins' switches look like the same control.
   
   Its radius and height come from the bar's shared tokens, so the capsule is
   exactly as tall as the search box and turns the same corners: the two read as
   one strip, not as two widgets of different sizes bolted together. */
.dtm-search-fold {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  height: var(--dtm-control-height);
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
  border-radius: var(--dtm-radius);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #5b6472);
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease;
}
.dtm-search-fold:hover {
  background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.06));
  color: var(--dsw-alias-label-primary, #1a1a1a);
}
.dtm-search-fold[data-on='true'] {
  color: var(--dsw-alias-label-primary, #1a1a1a);
}
.dtm-search-fold:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #247bbf);
  outline-offset: 1px;
}
/* The track carries the state: muted when off, brand-filled when on. */
.dtm-search-fold-track {
  position: relative;
  flex: none;
  width: 24px;
  height: 14px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.24));
  transition: background 120ms ease;
}
.dtm-search-fold[data-on='true'] .dtm-search-fold-track {
  background: var(--dsw-alias-brand-primary, #247bbf);
}
.dtm-search-fold-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--dsw-alias-label-primary-foreground, #ffffff);
  transition: transform 120ms ease;
}
.dtm-search-fold[data-on='true'] .dtm-search-fold-thumb {
  transform: translateX(10px);
}
@media (prefers-reduced-motion: reduce) {
  .dtm-search-fold-track,
  .dtm-search-fold-thumb { transition: none; }
}
.dtm-search-fold-label {
  white-space: nowrap;
}
.dtm-viewport {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  /* Asymmetric on purpose: the cards sit close to the left edge, and the wide
     right gutter is blank scroll space. Wheel events over a card land on its
     own scrollable answer box, and the gaps between cards are only a few dozen
     pixels, so without a blank strip there is almost nowhere to scroll the map
     itself. */
  padding: 20px 104px 28px 16px;
  box-sizing: border-box;
}
@media (max-width: 820px) {
  .dtm-viewport {
    padding: 16px 56px 24px 12px;
  }
}
@media (max-width: 480px) {
  .dtm-viewport {
    padding: 14px 16px 20px 12px;
  }
}
/* The map lays its turns out in rows, one card per column. The column count and
   the gap are the only two knobs: the card width derives from them, so a short
   last row keeps the same card size as every other row instead of stretching to
   fill the line.

   Both values are written inline by the view from its own measured width, and
   there is deliberately no media query here. A media query measures the
   viewport, but the map can be much narrower than the viewport — opening the
   sidebar or the right pane shrinks the column while the window stays wide. The
   view slices the turns into rows of that many cards, so if the stylesheet
   disagreed the two would fight: the view would group two cards per row while
   the stylesheet still sized each card to a quarter of it, leaving the cards
   bunched against the left edge. The values below are only the pre-measurement
   defaults for the first frame. */
.dtm-list {
  --dtm-columns: 4;
  --dtm-gap: 28px;
  display: flex;
  flex-direction: column;
  width: 100%;
  margin: 0 auto;
}
.dtm-row {
  display: flex;
  flex-direction: row;
  flex: none;
  align-items: stretch;
  width: 100%;
}
/* Cards are all one width, computed from the column count and the gap, so a
   short last row leaves space at the end instead of stretching its cards to
   twice the size of every other row's. */
.dtm-card {
  display: flex;
  flex-direction: column;
  /* One column's share of the row, after the gaps are taken out. Deriving it
     from the column count keeps a short last row at the same card width as
     every other row instead of stretching its cards to fill the line. */
  flex: 0 0 calc((100% - (var(--dtm-columns) - 1) * var(--dtm-gap)) / var(--dtm-columns));
  min-width: 0;
  height: 276px;
  box-sizing: border-box;
  border: 1px solid var(--dsh-border-subtle, rgba(0, 0, 0, 0.12));
  border-radius: 12px;
  background: var(--dsh-surface-raised, #ffffff);
  box-shadow: 0 3px 11px rgba(33, 48, 67, 0.08);
  overflow: hidden;
  transition: box-shadow 140ms ease, border-color 140ms ease;
}
.dtm-card:hover {
  border-color: var(--dsh-border-strong, rgba(0, 0, 0, 0.24));
  box-shadow: 0 8px 20px rgba(33, 48, 67, 0.13);
}
.dtm-head {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 14px 14px 10px;
}
.dtm-index {
  flex: none;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--dsh-surface-hover, rgba(0, 0, 0, 0.06));
  color: var(--dsh-text-secondary, #5b6472);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dtm-prompt {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  font-weight: 650;
  /* An explicit pixel line height, so the two-line clamp box is exactly twice
     it. No max-height: it fights the clamp and shaves the last line. */
  line-height: 20px;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  word-break: break-word;
}
.dtm-body {
  flex: 1 1 auto;
  min-height: 0;
  margin: 0 12px;
  padding: 12px 13px;
  border: 1px solid var(--dsh-border-subtle, rgba(0, 0, 0, 0.09));
  border-radius: 10px;
  background: var(--dsh-surface-sunken, rgba(0, 0, 0, 0.02));
  overflow-y: auto;
  font-size: 12.5px;
  line-height: 1.68;
  white-space: pre-wrap;
  word-break: break-word;
  overscroll-behavior: contain;
}
.dtm-body.dtm-muted {
  opacity: 0.5;
  font-style: italic;
}
.dtm-foot {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px 12px;
}
/* The route that produced this card's answer, as the raw provider/model ids.
   One truncating line: a proxied route id can be long, and the label is a
   reminder rather than a paragraph. min-width: 0 is what lets a flex child
   shrink below its content width so the ellipsis can engage at all.
   12px and a text-secondary color rather than a lighter opacity: at 11px and
   0.55 alpha the contrast against the card surface measured 3.83:1, under the
   4.5:1 body floor. The label still reads as reference information because it
   sits opposite the button and never wraps. */
.dtm-model {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsh-text-secondary, #5b6472);
  font-variant-numeric: tabular-nums;
}
/* A turn with no recorded attribution keeps the slot so the footer height and
   the button position stay identical on every card. */
.dtm-model-empty {
  visibility: hidden;
}
.dtm-go {
  flex: none;
  padding: 4px 14px;
  border: 1px solid var(--dsh-border-subtle, rgba(0, 0, 0, 0.16));
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  line-height: 1.6;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dtm-go:hover {
  background: var(--dsh-surface-hover, rgba(0, 0, 0, 0.06));
  border-color: var(--dsh-border-strong, rgba(0, 0, 0, 0.28));
}
.dtm-go:focus-visible {
  outline: 2px solid var(--dsh-accent, #247bbf);
  outline-offset: 2px;
}
/* The card the reader is parked on while stepping through hits. A ring, not a
   fill: every hit already carries the blue outline, and the current one has to
   stand out from the others without hiding that it is also a hit. */
.dtm-card-current {
  outline: 2px solid var(--dsh-accent, #247bbf);
  outline-offset: 2px;
}
/* A gap between two cards in the same row, carrying a right-pointing arrow.
   Every row runs the same way, so the arrow always points right.
   The head is a filled triangle, matching the row-to-row bridge's arrowhead: the
   two connectors are the same kind of thing, so they should not be drawn two
   different ways. A border-built chevron would read as a lighter, hollow mark
   next to the solid head below.
   The line is its own box ending where the head begins, not a background on the
   whole gap. Both marks are translucent, so anything that overlaps stacks the
   two alphas into a darker patch right where the head sits. A background on the
   gap cannot avoid that: background-color fills the entire box regardless of
   background-size, which only clips background images. */
.dtm-gap {
  flex: none;
  position: relative;
  width: var(--dtm-gap);
  align-self: center;
  height: 2px;
}
.dtm-gap::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  /* Stops at the head's left edge, which is 8px wide and pinned right. */
  right: 8px;
  background: var(--dsh-border-subtle, rgba(0, 0, 0, 0.18));
}
.dtm-gap::after {
  content: '';
  position: absolute;
  top: 50%;
  right: 0;
  width: 0;
  height: 0;
  /* The bridge's head rotated a quarter turn: same 8px length and 10px width,
     so the two connectors carry identical arrowheads. */
  border-top: 5px solid transparent;
  border-bottom: 5px solid transparent;
  border-left: 8px solid var(--dsh-border-subtle, rgba(0, 0, 0, 0.28));
  transform: translateY(-50%);
}
/* The row-to-row connector. Every row runs left to right, so the line has to
   leave the last card of one row, run back across the full width, and drop into
   the first card of the next.
   It is one SVG path, deliberately: drawing it from CSS borders needs two boxes
   (the run sits in the middle, with verticals only at the ends), and two boxes
   have to meet at a seam that every size change can break. A single stroked path
   has no seam to get wrong.
   No viewBox, so user units are CSS pixels and nothing is scaled: the corner
   radii and the arrowhead keep their shape at any width. */
.dtm-bridge {
  display: block;
  flex: none;
  width: 100%;
  height: 60px;
  overflow: visible;
}
.dtm-bridge-path {
  fill: none;
  stroke: var(--dsh-border-subtle, rgba(0, 0, 0, 0.18));
  stroke-width: 2;
}
.dtm-bridge-head {
  fill: var(--dsh-border-subtle, rgba(0, 0, 0, 0.28));
}
/* While the map is the active view, the composer is hidden.
   The map is a navigation surface, not a place to type: the composer sits at the
   bottom of the same scroll body and would look like the map were laid over a
   conversation. The host's own structure makes this a two-part move — the view
   marks the scroll container (see markSurface), and this rule reacts to the
   mark. Scoping by attribute rather than by class keeps the rule inert the
   moment the map unmounts, without any cleanup in CSS.
   Only the composer seat is hidden. The width handles are separate elements and
   stay: the map is a wide grid, and being able to widen the column is still
   useful there. */
[data-conversation-scroll][data-dtm-surface] > [data-composer-seat] {
  display: none;
}
.dtm-empty {
  max-width: 520px;
  margin: 48px auto;
  text-align: center;
  font-size: 13px;
  line-height: 1.7;
  opacity: 0.6;
}
.dtm-card-hit {
  border-color: var(--dsh-accent, #247bbf);
  box-shadow: 0 0 0 2px var(--dsh-accent-soft, rgba(36, 123, 191, 0.28)), 0 8px 20px rgba(33, 48, 67, 0.13);
}
/* Non-matches recede by losing their surface and shadow, not their text
   contrast: dimming the whole card with opacity drops the label and body below
   readable contrast, and a map you cannot read while searching is worse than
   one that stays legible. */
.dtm-card-dim {
  background: transparent;
  box-shadow: none;
  border-color: var(--dsh-border-subtle, rgba(0, 0, 0, 0.08));
}
.dtm-card-dim:hover {
  background: var(--dsh-surface-raised, #ffffff);
  box-shadow: 0 3px 11px rgba(33, 48, 67, 0.08);
}
`

    /**
     * Join the readable text of one assistant payload.
     * @param blocks - `AssistantBlock[]`-shaped array, or anything else.
     * @returns joined text, or an empty string.
     */
    function textOf(blocks) {
      if (!Array.isArray(blocks)) return ''
      const parts = []
      for (const block of blocks) {
        if (block !== null && typeof block === 'object' && block.kind === 'text'
          && typeof block.text === 'string' && block.text !== '') {
          parts.push(block.text)
        }
      }
      return parts.join('\n\n').trim()
    }

    /**
     * Join the readable text of one user message's content blocks.
     *
     * User content uses `type` tags rather than the assistant `kind` tags, and
     * non-text blocks (images, files) are named so a prompt that carried an
     * attachment still reads as something rather than an empty string.
     * @param content - `ContentBlock[]`-shaped array, or anything else.
     * @returns joined text, or an empty string.
     */
    function promptTextOf(content) {
      if (!Array.isArray(content)) return ''
      const parts = []
      for (const block of content) {
        if (block === null || typeof block !== 'object') continue
        if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
          parts.push(block.text)
        } else if (block.type === 'image') {
          parts.push('[图片]')
        } else if (block.type === 'file') {
          const name = block.attachment !== null && typeof block.attachment === 'object'
            && typeof block.attachment.name === 'string'
            ? block.attachment.name
            : ''
          parts.push(name === '' ? '[文件]' : '[文件: ' + name + ']')
        }
      }
      return parts.join('\n').trim()
    }

    /**
     * Whether a Chat node contributes a visible row.
     *
     * Mirrors ui-chat's `isVisibleChatNode`: a node is hidden when a plugin
     * marks it `visibility: 'hidden'`, and system prompts never render. Reading
     * hidden nodes would put text on a card that the conversation does not
     * show, and would point `前往` at a row that is not on screen.
     * @param node - projected Chat node.
     * @returns whether the node is part of the rendered conversation.
     */
    function isVisibleNode(node) {
      if (node.visibility !== 'visible') return false
      if (node.kind === 'system-prompt') return false
      if (node.kind === 'command') {
        const data = node.data
        if (data !== null && typeof data === 'object') {
          if (data.name === 'permission') return false
          if (data.name === 'team' && data.outcome?.kind !== 'error') {
            const selection = typeof data.args === 'string' ? data.args.trim() : ''
            if (selection === 'on' || selection === 'off') return false
          }
        }
      }
      return true
    }

    /**
     * Collect one turn's prompt and final answer from the Chat snapshot.
     *
     * Both come from the same ordered Location index, which lists every node
     * of the turn in anchor order, hidden ones included. The prompt is the
     * first visible user node carrying text (a later user message in the same
     * turn is steering and does not re-title the card, matching the rail); the
     * answer is the last visible `assistant-step` node carrying text, since a
     * turn spans several steps and only the final one is the reply.
     *
     * The node kind is `assistant-step`, not `assistant`: the raw projection
     * node is `AssistantMessageNode`, but Chat publishes it under the step
     * kind, and matching the raw name silently yields no reply at all.
     * @param chat - current Chat target snapshot, when assembled.
     * @param turn - turn number.
     * @returns full prompt, answer, and how many content nodes exist and how
     *   many of those are visible.
     */
    function contentForTurn(chat, turn) {
      const empty = { prompt: '', answer: '', visible: 0, total: 0, model: '' }
      if (chat === undefined || chat === null) return empty
      let keys
      try {
        keys = chat.locations.getTurn(turn)
      } catch {
        return empty
      }
      if (!Array.isArray(keys)) return empty
      let prompt = ''
      let answer = ''
      let visible = 0
      let total = 0
      let model = ''
      for (const key of keys) {
        const node = chat.nodes.get(key)
        if (node === null || typeof node !== 'object') continue
        // The turn footer is where the Chat target keeps per-turn accounting.
        // It is read on every node, not only visible ones: a card whose answer
        // was compacted still wants to say which route produced the turn.
        if (node.kind === 'turn-tail') {
          model = routeLabelOfTurnTail(node.data)
          continue
        }
        if (node.kind !== 'user' && node.kind !== 'assistant-step') continue
        total += 1
        if (!isVisibleNode(node)) continue
        visible += 1
        const data = node.data
        if (data === null || typeof data !== 'object') continue
        if (node.kind === 'user') {
          const candidate = promptTextOf(data.content)
          if (prompt === '' && candidate !== '') prompt = candidate
        } else {
          const candidate = textOf(data.blocks)
          if (candidate !== '') answer = candidate
        }
      }
      return { prompt, answer, visible, total, model }
    }

    /**
     * The provider/model route one turn actually ran on.
     *
     * Read from the turn footer's accounting rather than from the assistant
     * message: `tokenUsage.routes` is the Chat target's own record of every
     * route that contributed a billed attempt, and it is the only place the
     * attribution survives into the client. A turn that billed no request, or
     * one whose attempts did not all report a route, simply yields ''.
     * @param data - one `turn-tail` node's data.
     * @returns the label, or '' when the turn carries no attribution.
     */
    function routeLabelOfTurnTail(data) {
      if (data === null || typeof data !== 'object') return ''
      const usage = data.tokenUsage
      if (usage === null || typeof usage !== 'object') return ''
      const routes = usage.routes
      if (!Array.isArray(routes) || routes.length === 0) return ''
      // A turn that switched mid-way billed several routes; name the last one,
      // which is the route that produced the answer the card shows.
      const last = routes[routes.length - 1]
      if (last === null || typeof last !== 'object') return ''
      const provider = typeof last.provider === 'string' ? last.provider : ''
      const model = typeof last.model === 'string' ? last.model : ''
      if (provider === '' || model === '') return ''
      return provider + '/' + model
    }

    /**
     * Normalize one `turnOutline` wire entry.
     * @param value - raw projection entry.
     * @returns the fields the map needs, or undefined when the entry cannot be
     *   navigated (a card without turn or seq has no destination).
     */
    function outlineEntry(value) {
      if (value === null || typeof value !== 'object') return undefined
      const turn = value.turn
      const seq = value.seq
      if (!Number.isSafeInteger(turn) || turn < 0) return undefined
      if (!Number.isSafeInteger(seq) || seq < 0) return undefined
      return {
        turn,
        seq,
        prompt: typeof value.prompt === 'string' ? value.prompt : '',
        response: typeof value.response === 'string' ? value.response : '',
      }
    }

    /**
     * Read the ordered turn list out of the `turnOutline` projection value.
     * @param outline - projection value, treated as wire data.
     * @returns navigable turns ascending by turn number.
     */
    function outlineTurns(outline) {
      if (!Array.isArray(outline)) return []
      const seen = new Set()
      const turns = []
      for (const raw of outline) {
        const entry = outlineEntry(raw)
        if (entry === undefined || seen.has(entry.turn)) continue
        seen.add(entry.turn)
        turns.push(entry)
      }
      return turns.sort((left, right) => left.turn - right.turn)
    }

    /**
     * Find the Chat view's rendered row for one turn.
     * @param turn - turn number.
     * @returns the row element, or null while the Chat view is not mounted.
     */
    function chatRow(turn) {
      const rows = document.querySelectorAll('[' + TURN_ATTR + ']')
      for (const row of rows) {
        if (row.getAttribute(TURN_ATTR) === String(turn)) return row
      }
      return null
    }

    /**
     * Find the host's Chat tab inside this conversation panel.
     *
     * Since DSH 0.2.3-alpha.2 the view slot's `openView(view, focus)` only
     * forwards a focus request to a View whose Definition lists that focus
     * kind in `accepts`, and Chat lists none. The slot exposes no plain
     * select-view callback, so the map switches back by clicking the Chat tab,
     * which runs the shell's own `selectView('chat')`. The Chat tab is the
     * fixed first tab of the strip; walking up from the map root keeps the
     * lookup inside this panel when conversations sit side by side.
     *
     * @param root - the map's root element.
     * @returns the Chat tab button, or null when the strip is not rendered.
     */
    function chatTab(root) {
      let scope = root === null || root === undefined ? null : root.parentElement
      while (scope !== null && scope !== undefined) {
        if (typeof scope.querySelector === 'function') {
          const strip = scope.querySelector('[' + TABS_ATTR + ']')
          if (strip !== null) return strip.querySelector('[role="tab"]')
        }
        scope = scope.parentElement
      }
      return null
    }

    /**
     * Resolve the scrollport that actually scrolls a node.
     * @param node - element to start from; the node itself is considered.
     * @returns the nearest scrollable ancestor (or the node), or null.
     */
    function scrollportOf(node) {
      let current = node
      while (current !== null) {
        const style = window.getComputedStyle(current)
        if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight) {
          return current
        }
        current = current.parentElement
      }
      return null
    }

    /**
     * Align one Chat row under the scrollport's top edge and report the move
     * as a reader scroll, so the Chat view stops following the tail.
     * @param row - rendered Turn row.
     */
    function landOn(row) {
      const scroller = scrollportOf(row)
      if (scroller === null) {
        row.scrollIntoView({ block: 'start' })
        return
      }
      const delta = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      scroller.scrollTop += delta - LANDING_OFFSET
      scroller.dispatchEvent(new Event('scroll', { bubbles: false }))
    }

    /**
     * Land on one turn once the Chat view has mounted its row. The row is
     * polled because the view renders after selection, and the alignment is
     * repeated once so a late layout pass cannot undo the landing.
     * @param turn - destination turn.
     */
    function landWhenReady(turn) {
      const started = Date.now()
      const attempt = () => {
        const row = chatRow(turn)
        if (row !== null) {
          landOn(row)
          window.setTimeout(() => {
            const again = chatRow(turn)
            if (again !== null) landOn(again)
          }, 140)
          return
        }
        if (Date.now() - started > LANDING_TIMEOUT_MS) return
        window.setTimeout(attempt, LANDING_POLL_MS)
      }
      window.setTimeout(attempt, 0)
    }

    /**
     * Per-turn content cache, keyed by Session.
     *
     * Reading one turn's full text walks every node of that turn, and a chat
     * snapshot changes on every streamed event. Without a cache each change
     * re-walks every turn in the conversation, which is the bulk of the work
     * when a long session is open.
     *
     * The cache is keyed on the turn's node-key array, which the Chat location
     * index keeps identity-stable while the turn's membership is unchanged
     * (`updateIndex` in `chat-snapshot-builder.ts:345` reuses the previous
     * array when the references match). So a change in one turn only
     * recomputes that turn.
     */
    const contentCache = new Map()

    /**
     * One turn's content, reusing the previous result when its membership and
     * node identities are unchanged.
     * @param sessionId - owning Session, to keep caches apart.
     * @param chat - current Chat target snapshot.
     * @param turn - turn number.
     * @returns the turn's prompt, answer, and visibility counts.
     */
    function cachedContentForTurn(sessionId, chat, turn) {
      if (chat === undefined || chat === null) return contentForTurn(chat, turn)
      let keys
      try {
        keys = chat.locations.getTurn(turn)
      } catch {
        return contentForTurn(chat, turn)
      }
      let perSession = contentCache.get(sessionId)
      if (perSession === undefined) {
        perSession = new Map()
        contentCache.set(sessionId, perSession)
      }
      const cached = perSession.get(turn)
      if (cached !== undefined && cached.keys === keys) {
        // Same membership array. The nodes behind those keys can still have
        // changed in place (streaming text), so compare the node identities
        // before reusing.
        let same = true
        for (let i = 0; i < keys.length; i += 1) {
          if (cached.nodes[i] !== chat.nodes.get(keys[i])) { same = false; break }
        }
        if (same) return cached.value
      }
      const value = contentForTurn(chat, turn)
      const nodes = new Array(keys.length)
      for (let i = 0; i < keys.length; i += 1) nodes[i] = chat.nodes.get(keys[i])
      perSession.set(turn, { keys, nodes, value })
      return value
    }

    /**
     * Whether two cards would render identically.
     *
     * Typing in the search box re-renders the whole map, and every card is a
     * fixed-size box with a scrollable body. Comparing the props that reach
     * the DOM keeps a keystroke from rebuilding cards whose content and
     * highlight state did not change.
     * @param previous - props from the last render.
     * @param next - props from this render.
     * @returns whether the card can be skipped.
     */
    function sameCard(previous, next) {
      return previous.entry === next.entry
        && previous.entry.turn === next.entry.turn
        && previous.prompt === next.prompt
        && previous.answer === next.answer
        && previous.model === next.model
        && previous.matched === next.matched
        && previous.dimmed === next.dimmed
        && previous.current === next.current
        && previous.t === next.t
        && previous.onGo === next.onGo
    }

    /**
     * The text one card actually shows.
     *
     * Both the card and the search resolve their text through this, so a search
     * hit always means a visible hit. The fallback matters: a turn whose nodes
     * are not paged in yet shows the `turnOutline` preview.
     * @param entry - normalized outline entry.
     * @param found - the turn's full content, or undefined when not loaded.
     * @param t - locale lookup for the placeholder strings.
     * @returns the prompt and body strings the card renders.
     */
    function cardTextOf(entry, found, t) {
      const fullPrompt = found === undefined ? '' : found.prompt
      const fullAnswer = found === undefined ? '' : found.answer
      const prompt = fullPrompt !== ''
        ? fullPrompt
        : (entry.prompt !== '' ? entry.prompt : t('map.prompt.empty'))
      const body = fullAnswer !== '' ? fullAnswer : entry.response
      return { prompt, body: body === '' ? t('map.answer.empty') : body }
    }

    /** {@link Card}, skipped when its props are unchanged. */
    const MemoCard = React.memo === undefined ? Card : React.memo(Card, sameCard)

    /**
     * One map card: turn badge and prompt in the head, answer in a framed body.
     */
    function Card(props) {
      const { entry, prompt, answer, model, matched, dimmed, current, t, onGo } = props
      // Resolved through the same helper the search uses, so what the card
      // shows and what the search can find never drift apart.
      const text = cardTextOf(entry, { prompt, answer }, t)
      const shownPrompt = text.prompt
      const body = text.body
      const muted = body === '' || body === t('map.answer.empty')
      const head = [
        h('span', { className: 'dtm-index' }, t('map.turn', { n: entry.turn })),
        h('span', { className: 'dtm-prompt', title: shownPrompt }, shownPrompt),
      ]
      // The route sits on the leading edge of the footer, opposite the "go"
      // button. It is deliberately one truncating line: a proxy route id can
      // be long, and the label is a reminder, not a paragraph.
      const foot = h('div', { className: 'dtm-foot' },
        h('span', {
          className: model === '' ? 'dtm-model dtm-model-empty' : 'dtm-model',
          title: model,
        }, model),
        h('button', {
          type: 'button',
          className: 'dtm-go',
          title: t('map.go.title'),
          onClick: () => { onGo(entry) },
        }, t('map.go')),
      )
      const className = ['dtm-card']
      if (matched) className.push('dtm-card-hit')
      // The card the reader is currently parked on, when stepping through hits.
      // A separate ring from the hit outline: every hit is outlined, only the
      // one under the viewport is ringed.
      if (current) className.push('dtm-card-current')
      if (dimmed) className.push('dtm-card-dim')
      return h('div', {
        className: className.join(' '),
        // Lets the view find this card to scroll a search hit into view without
        // holding a ref per card.
        'data-dtm-turn': entry.turn,
      },
        h('div', { className: 'dtm-head' }, head),
        h('div', { className: muted ? 'dtm-body dtm-muted' : 'dtm-body' },
          muted ? t('map.answer.empty') : body),
        foot,
      )
    }

    /**
     * The map view body.
     * @param props - Conversation view props: standard Session hooks, the
     *   view owner's navigation callbacks, locale, and the injected Session
     *   control face.
     */
    function TurnMapView(props) {
      const { useProjection, useChat, openView, t, loadThrough, sessionId } = props
      const outline = useProjection('turnOutline')
      // `useChat` is ui-chat's own standard Session hook, so every session
      // scope receives it. Reading it subscribes to the Chat target, which
      // activates that target for the rest of the Session and keeps full
      // answer text readable while the map tab is selected. The absence guard
      // only covers a shell that assembled this view without ui-chat loaded.
      const chat = typeof useChat === 'function' ? useChat(value => value) : undefined

      const rootRef = React.useRef(null)

      // Mark the scroll container this view lives in, so the stylesheet can hide
      // the composer while the map is showing. The composer is a sibling of the
      // view inside `[data-conversation-scroll]`, and a sibling cannot be
      // selected from here, so the container itself carries the flag.
      //
      // A layout effect, not an effect: the mark has to be on the container
      // before the browser paints, or the composer flashes for a frame every
      // time the tab is opened. The count guard is there because two maps can be
      // mounted at once (a split pane), and the first one to unmount must not
      // strip the flag the other still needs.
      React.useLayoutEffect(() => {
        const root = rootRef.current
        if (root === null) return undefined
        const scroller = root.closest('[data-conversation-scroll]')
        if (scroller === null) return undefined
        const marks = surfaceMarks
        const seen = marks.get(scroller)
        if (seen === undefined) marks.set(scroller, { count: 1 })
        else seen.count += 1
        scroller.setAttribute(SURFACE_ATTR, '')
        return () => {
          const current = marks.get(scroller)
          if (current === undefined) return
          current.count -= 1
          if (current.count > 0) return
          marks.delete(scroller)
          scroller.removeAttribute(SURFACE_ATTR)
        }
      }, [])

      // The list's content width, tracked so the row length can follow the same
      // breakpoints the stylesheet uses. Without it the grouping would stay at
      // four columns while the cards had already narrowed to one per line.
      // Negative until measured, so an unmeasured first frame is not mistaken
      // for a zero-width one.
      const [listWidth, setListWidth] = React.useState(-1)
      React.useEffect(() => {
        const root = rootRef.current
        if (root === null) return undefined
        // Measure the scroller's content box, which is what the cards are laid
        // out in: its padding is outside the list.
        const measure = () => { setListWidth(root.clientWidth) }
        measure()
        if (typeof ResizeObserver !== 'function') {
          window.addEventListener('resize', measure)
          return () => { window.removeEventListener('resize', measure) }
        }
        const observer = new ResizeObserver(measure)
        observer.observe(root)
        return () => { observer.disconnect() }
      }, [])

      const entries = React.useMemo(() => outlineTurns(outline), [outline])

      // Scroll position: always the newest turn, never a remembered one.
      //
      // An earlier version stored the reader's offset per session and restored
      // it. That was wrong in practice: the map grows at the bottom as the
      // conversation continues, so a pixel offset that meant "two rows up from
      // the end" on Monday means "somewhere in the middle" on Friday. The reader
      // kept opening the map in odd places and could not tell why. Opening at the
      // bottom is also the honest default — the newest turn is what a reader
      // wants to see, and scrolling up is a deliberate act.
      //
      // The effect depends on the card count because the outline projection
      // arrives asynchronously: the first render has no cards and no viewport to
      // scroll, so `rootRef.current` is null and it would bail. Keying on
      // `entries.length` makes it run again once the cards exist.
      //
      // It lands exactly once per mount. The effect re-runs whenever the card
      // count changes — a new turn arriving while the reader is midway up the map
      // — and without the guard that would yank them back to the bottom in the
      // middle of reading.
      const landedRef = React.useRef(false)
      React.useEffect(() => {
        if (landedRef.current) return undefined
        const root = rootRef.current
        if (root === null) return undefined
        // Scroll whichever box actually scrolls, exactly as the search reveal
        // does. The map's own viewport has no definite height to overflow, so in
        // the host the outer [data-conversation-scroll] box is what moves;
        // writing the viewport's scrollTop is a no-op there. `scrollportOf`
        // returns the viewport itself when it *is* the scroller, so both layouts
        // are covered.
        const scroller = scrollportOf(root) ?? root
        // On the first pass the cards may not have been laid out yet, so
        // `scrollHeight` still equals `clientHeight` and there is nothing to
        // scroll to. Retry on the next frames until the list has height.
        //
        // The retry budget is generous on purpose. A long map lays its cards out
        // over several frames, and giving up early leaves the viewport at the
        // top — the symptom this is meant to prevent. When the budget does run
        // out, the last frame still applies whatever height exists, so the map
        // lands as close to the bottom as it can.
        let frame = 0
        let attempts = 0
        const apply = () => {
          const max = scroller.scrollHeight - scroller.clientHeight
          const last = attempts >= SCROLL_RESTORE_LIMIT
          if (max > 0 || last) {
            scroller.scrollTop = max
            landedRef.current = true
            return
          }
          attempts += 1
          frame = window.requestAnimationFrame(apply)
        }
        apply()
        return () => { if (frame !== 0) window.cancelAnimationFrame(frame) }
      }, [entries.length])

      const content = React.useMemo(() => {
        const found = new Map()
        for (const entry of entries) {
          found.set(entry.turn, cachedContentForTurn(sessionId, chat, entry.turn))
        }
        return found
      }, [entries, chat, sessionId])

      // Search filters by highlight, not by removal: the map is a map, so a
      // hit stays where it is and the rest of the row dims around it. That
      // keeps the reader's spatial memory of the conversation intact, which is
      // the whole point of laying turns out in order.
      //
      // It matches the text a card actually shows, resolved through the same
      // helper the card uses. Searching the raw full text would miss every
      // turn whose nodes are not paged in yet, because those cards fall back to
      // the outline preview and their full text is simply empty.
      const [query, setQuery] = React.useState('')
      // Whether non-matching turns are folded away while a search runs. On by
      // default: a 300-turn map is roughly 75 rows, and collapsing it to the
      // handful of hits is the whole point. The reader can turn it off to keep
      // the surrounding context, and clearing the search restores everything.
      //
      // The choice is a preference, not session state: it is stored globally and
      // read on mount, so a reader who prefers the full map keeps it in every
      // session instead of re-toggling it once per conversation.
      const [folded, setFolded] = React.useState(readFoldedPreference)
      // Persist on change. Wrapped because storage can be unavailable (a
      // hardened profile), and a preference that cannot be saved is not worth
      // breaking the view over.
      React.useEffect(() => { writeFoldedPreference(folded) }, [folded])
      // Which hit the reader is parked on, as an index into `hitTurns`.
      const [cursor, setCursor] = React.useState(0)
      const needle = query.trim().toLowerCase()
      const matches = React.useMemo(() => {
        const hits = new Set()
        if (needle === '') return hits
        for (const entry of entries) {
          const text = cardTextOf(entry, content.get(entry.turn), t)
          if (text.prompt.toLowerCase().includes(needle) || text.body.toLowerCase().includes(needle)) {
            hits.add(entry.turn)
          }
        }
        return hits
      }, [needle, entries, content, t])

      // The hits in reading order. `matches` is a Set, which has no order, and
      // stepping through hits has to follow the map rather than insertion.
      const hitTurns = React.useMemo(() => {
        if (needle === '') return []
        const ordered = []
        for (const entry of entries) {
          if (matches.has(entry.turn)) ordered.push(entry.turn)
        }
        return ordered
      }, [needle, entries, matches])

      // A new query restarts the walk at the first hit. Without this the cursor
      // keeps a stale index and `3 / 2` can appear after narrowing the search.
      React.useEffect(() => { setCursor(0) }, [needle])

      // What the reader can actually see: with folding on, only the hits.
      // Everything else keeps its position.
      //
      // A query with no hits does not fold at all. Collapsing to nothing would
      // look like the map lost its contents, which reads as a bug rather than
      // as "nothing matched"; showing every card dimmed says the same thing
      // without the scare.
      const visibleEntries = React.useMemo(() => {
        if (needle === '' || !folded || matches.size === 0) return entries
        return entries.filter((entry) => matches.has(entry.turn))
      }, [entries, needle, folded, matches])

      /**
       * Scroll one turn's card into the middle of the viewport.
       *
       * Searching a long map is useless if the hits stay off screen: at four
       * columns a 300-turn session is about 75 rows tall, so a hit three rows
       * from the bottom is still a dozen screens away. This is the only thing
       * that makes a hit findable, so it runs both when the query settles and
       * when the reader steps to the next one.
       */
      const revealTurn = React.useCallback((turn) => {
        const root = rootRef.current
        if (root === null || turn === undefined) return
        // The cards are keyed by turn, so the attribute lookup finds the one
        // card without keeping a ref per row.
        const selector = '[data-dtm-turn="' + String(turn) + '"]'
        const card = root.querySelector(selector)
        if (card === null) return
        // Scroll whichever box actually scrolls. The map's own viewport has no
        // definite height to overflow, so the host's outer scroll container is
        // what moves; writing scrollTop on the viewport was a no-op and left the
        // hits off screen. Prefer the outer box when it can scroll, else the
        // viewport (a future host change may hand scrolling to the view).
        const scroller = scrollportOf(root) ?? root
        // Measure with rectangles rather than `offsetTop`: that one is relative
        // to the nearest positioned ancestor, and the scroller is not
        // positioned, so it would be measured against some outer element.
        // Rectangles are viewport-relative for both nodes, so the difference is
        // the card's offset inside the scroller regardless of layout.
        const cardBox = card.getBoundingClientRect()
        const rootBox = scroller.getBoundingClientRect()
        const offsetInRoot = cardBox.top - rootBox.top + scroller.scrollTop
        // Centre it rather than top-aligning: a hit with context above and below
        // reads better than one jammed against the top edge.
        const top = offsetInRoot - (scroller.clientHeight - cardBox.height) / 2
        const max = scroller.scrollHeight - scroller.clientHeight
        const wanted = Math.max(0, Math.min(max, top))
        scroller.scrollTop = wanted
      }, [])

      // Jump to the first hit once the query stops changing, and to the cursor's
      // hit when the reader steps. The layout must have run first, so this waits
      // a frame: the card's `offsetTop` is only meaningful after it is laid out.
      React.useEffect(() => {
        if (needle === '') return undefined
        if (hitTurns.length === 0) return undefined
        const turn = hitTurns[Math.min(cursor, hitTurns.length - 1)]
        const frame = window.requestAnimationFrame(() => { revealTurn(turn) })
        return () => window.cancelAnimationFrame(frame)
      }, [needle, cursor, hitTurns, revealTurn])

      /** Step through the hits, wrapping at either end. */
      const step = React.useCallback((delta) => {
        if (hitTurns.length === 0) return
        setCursor((previous) => {
          const next = (previous + delta + hitTurns.length) % hitTurns.length
          return next
        })
      }, [hitTurns])

      // Older turns load on demand, not on open.
      //
      // Paging the window back to the first turn makes every card read its full
      // text, but it also leaves the whole history resident in the Chat
      // viewport, and Chat rows are not virtualised: a long session ends up
      // with over a thousand mounted rows. Switching from the map back to the
      // conversation then remounts all of them, which is exactly the stall the
      // eager version caused.
      //
      // So the window is only extended when the reader actually scrolls up past
      // what is loaded, and only far enough to cover the card they are looking
      // at. Cards that have not been reached keep the outline preview, which is
      // honest about being a preview and costs nothing.
      const oldestTurn = entries.length === 0 ? undefined : entries[0].turn
      const ensureLoaded = React.useCallback((turn) => {
        if (typeof loadThrough !== 'function') return
        const target = entries.find((entry) => entry.turn === turn)
        if (target === undefined) return
        const found = content.get(turn)
        if (found !== undefined && found.total > 0) return
        void Promise.resolve(loadThrough(target.seq)).catch(() => {})
      }, [entries, content, loadThrough])

      const onScroll = React.useCallback(() => {
        const root = rootRef.current
        if (root === null) return
        // Scrolling up reveals older cards; page just enough to fill them.
        if (root.scrollTop > SCROLL_LOAD_MARGIN_PX) return
        if (oldestTurn === undefined) return
        ensureLoaded(oldestTurn)
      }, [oldestTurn, ensureLoaded])

      const onGo = React.useCallback((entry) => {
        // Page the destination into the loaded window first, so the Chat view
        // has a row to land on when it mounts. The switch happens regardless of
        // the page result: an unreachable row leaves the reader at the Chat
        // view rather than stuck on the map.
        const ready = typeof loadThrough === 'function'
          ? Promise.resolve(loadThrough(entry.seq)).catch(() => {})
          : Promise.resolve()
        void ready.then(() => {
          // `openView('chat', '')` stopped switching views once focus became
          // kind-tagged and gated by the target View's `accepts` (Chat accepts
          // none), so click the host's Chat tab instead. The openView call
          // stays only as a fallback for a shell that renders no tab strip.
          const tab = chatTab(rootRef.current)
          if (tab !== null) tab.click()
          else openView(CHAT_VIEW_ID, '')
          landWhenReady(entry.turn)
        })
      }, [loadThrough, openView])

      // Lay the turns out in rows of `columns`, every row running left to right.
      // A long conversation then reads in two dimensions instead of one endless
      // strip, which is the difference between scanning and scrubbing.
      //
      // The count comes from the measured width of the list, and it is also
      // handed to the stylesheet as an inline custom property, so the row
      // grouping and the card width can never disagree. A media query could not
      // do this: it measures the viewport, while the map is only as wide as the
      // conversation column, which the sidebar and the right pane shrink.
      const columns = columnsForWidth(listWidth)
      const rows = []
      for (let start = 0; start < visibleEntries.length; start += columns) {
        rows.push(visibleEntries.slice(start, start + columns))
      }

      const rendered = rows.map((rowEntries, rowIndex) => {
        const cells = []
        rowEntries.forEach((entry, columnIndex) => {
          const found = content.get(entry.turn)
          const hit = matches.has(entry.turn)
          cells.push(h(MemoCard, {
            key: entry.turn,
            entry,
            prompt: found === undefined ? '' : found.prompt,
            answer: found === undefined ? '' : found.answer,
            model: found === undefined ? '' : found.model,
            matched: hit,
            // Only dim when a search is actually running and this card missed.
            dimmed: needle !== '' && !hit,
            current: hit && hitTurns[cursor] === entry.turn,
            t,
            onGo,
          }))
          // A gap after every card but the last in the row.
          if (columnIndex < rowEntries.length - 1) {
            cells.push(h('div', { key: 'gap-' + entry.turn, className: 'dtm-gap' }))
          }
        })
        const row = h('div', { key: 'row-' + rowIndex, className: 'dtm-row' }, cells)
        // The bridge to the next row: an SVG the layout effect fills in from the
        // cards on either side, because a single stroked path has no seam to get
        // wrong the way two bordered boxes do.
        if (rowIndex < rows.length - 1) {
          return [
            row,
            h('svg', {
              key: 'bridge-' + rowIndex,
              className: 'dtm-bridge',
              'data-dtm-bridge': '',
              'aria-hidden': 'true',
            },
            h('path', { className: 'dtm-bridge-path' }),
            h('polygon', { className: 'dtm-bridge-head' })),
          ]
        }
        return [row]
      })

      /**
       * Draw every row-to-row bridge from the cards on either side.
       *
       * The path leaves the last card of a row, drops, curves left, runs back
       * across, curves down, and lands on the first card of the next row. The
       * endpoints are measured from the laid-out cards rather than computed from
       * the column count: a last row can be short, a title can clamp, and the
       * real rectangles are exact in all those cases. Rects are viewport
       * relative, so both ends are expressed against the SVG's own box.
       */
      const drawBridges = React.useCallback(() => {
        const root = rootRef.current
        if (root === null) return
        const bridges = root.querySelectorAll('[data-dtm-bridge]')
        for (const svg of bridges) {
          const above = svg.previousElementSibling
          const below = svg.nextElementSibling
          if (above === null || below === null) continue
          const cardsAbove = above.querySelectorAll('.dtm-card')
          const cardsBelow = below.querySelectorAll('.dtm-card')
          if (cardsAbove.length === 0 || cardsBelow.length === 0) continue

          // The rightmost card above and the leftmost card below, found by
          // comparing positions rather than taking the first and last child.
          let from = cardsAbove[0]
          let fromLeft = from.getBoundingClientRect().left
          for (const card of cardsAbove) {
            const left = card.getBoundingClientRect().left
            if (left > fromLeft) { fromLeft = left; from = card }
          }
          let to = cardsBelow[0]
          let toLeft = to.getBoundingClientRect().left
          for (const card of cardsBelow) {
            const left = card.getBoundingClientRect().left
            if (left < toLeft) { toLeft = left; to = card }
          }

          const svgLeft = svg.getBoundingClientRect().left
          const fromBox = from.getBoundingClientRect()
          const toBox = to.getBoundingClientRect()
          const x1 = fromBox.left + fromBox.width / 2 - svgLeft
          const x2 = toBox.left + toBox.width / 2 - svgLeft

          let path
          let head
          if (Math.abs(x1 - x2) < BRIDGE_RADIUS * 2) {
            // One column, or a row so short the centres nearly coincide: the
            // bridge is a straight drop, and two corners would read as stray
            // hooks on either side of it.
            path = 'M ' + x2 + ' 0 L ' + x2 + ' ' + BRIDGE_DROP_END
            head = [x2 - BRIDGE_HEAD_W / 2, BRIDGE_DROP_END,
              x2 + BRIDGE_HEAD_W / 2, BRIDGE_DROP_END,
              x2, BRIDGE_DROP_END + BRIDGE_HEAD_H]
          } else {
            path = 'M ' + x1 + ' 0'
              + ' L ' + x1 + ' ' + (BRIDGE_RUN_Y - BRIDGE_RADIUS)
              + ' Q ' + x1 + ' ' + BRIDGE_RUN_Y + ' ' + (x1 - BRIDGE_RADIUS) + ' ' + BRIDGE_RUN_Y
              + ' L ' + (x2 + BRIDGE_RADIUS) + ' ' + BRIDGE_RUN_Y
              + ' Q ' + x2 + ' ' + BRIDGE_RUN_Y + ' ' + x2 + ' ' + (BRIDGE_RUN_Y + BRIDGE_RADIUS)
              + ' L ' + x2 + ' ' + BRIDGE_DROP_END
            head = [x2 - BRIDGE_HEAD_W / 2, BRIDGE_DROP_END,
              x2 + BRIDGE_HEAD_W / 2, BRIDGE_DROP_END,
              x2, BRIDGE_DROP_END + BRIDGE_HEAD_H]
          }
          svg.querySelector('.dtm-bridge-path').setAttribute('d', path)
          svg.querySelector('.dtm-bridge-head').setAttribute('points', head.join(' '))
        }
      }, [])

      // Draw after every render that could have moved a card, and after a resize.
      React.useEffect(() => { drawBridges() })

      // The empty-session branch MUST stay below every hook in this component.
      //
      // The outline projection arrives asynchronously: the first render has no
      // cards and takes this branch, then a later render has them and does not.
      // A conditional return placed ABOVE a hook makes the two renders call a
      // different number of hooks, and React throws #310 ("Rendered more hooks
      // than during the previous render") at the first hook past the branch.
      // The slot owner catches that and degrades the whole view to a blank
      // area, so the map never shows at all — which is exactly the failure this
      // branch used to cause while it sat above drawBridges' hooks.
      if (entries.length === 0) {
        return h('div', { className: 'dtm-root' },
          h('div', { className: 'dtm-empty' }, t('map.empty')))
      }

      // One bar: a search box (icon, field, count, ↑, ↓, ×) on the left, a
      // hairline divider, then the "hits only" checkbox on the right.
      const panel = h('div', { className: 'dtm-search' },
        h('div', { className: 'dtm-search-field' },
          // The magnifier is inline SVG, not a glyph: a text arrow or a Unicode
          // magnifier renders at a different weight in every font stack, and this
          // sits next to 13px text where that is visible.
          h('svg', {
            className: 'dtm-search-icon',
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': '1.6',
            'stroke-linecap': 'round',
            'aria-hidden': 'true',
          },
          h('circle', { cx: '7', cy: '7', r: '4.5' }),
          h('path', { d: 'M10.5 10.5 L14 14' })),
          h('input', {
            // Not `type="search"`: Chromium adds its own clear button to that
            // type, which put a second × beside the one drawn here. The custom
            // button is the single clear control.
            type: 'text',
            value: query,
            placeholder: t('map.search.placeholder'),
            'aria-label': t('map.search.placeholder'),
            onChange: (event) => { setQuery(event.target.value) },
            onKeyDown: (event) => {
              // Escape clears rather than leaving the reader stuck in a filtered
              // map with no obvious way back.
              if (event.key === 'Escape') {
                if (query === '') return
                event.preventDefault()
                setQuery('')
                return
              }
              // Enter steps through hits, the way every find-in-page works. Shift
              // reverses it.
              if (event.key !== 'Enter') return
              event.preventDefault()
              step(event.shiftKey ? -1 : 1)
            },
          }),
          // The count is always rendered, blank when idle: its cell is what keeps
          // the field and the buttons from shifting as matches come and go.
          h('span', { className: 'dtm-search-count' },
            needle === ''
              ? ''
              : t('map.search.hits', {
                n: hitTurns.length === 0 ? 0 : Math.min(cursor + 1, hitTurns.length),
                total: hitTurns.length,
              })),
          // The three controls keep their cells even when there is nothing to do:
          // hiding them with visibility rather than unmounting them is what stops
          // the box from reflowing as a search starts and stops.
          h('button', {
            type: 'button',
            className: 'dtm-search-step',
            title: t('map.search.prev') + ' (Shift+Enter)',
            'aria-label': t('map.search.prev'),
            disabled: hitTurns.length === 0,
            style: needle === '' || hitTurns.length === 0 ? { visibility: 'hidden' } : undefined,
            onClick: () => { step(-1) },
          }, '↑'),
          h('button', {
            type: 'button',
            className: 'dtm-search-step',
            title: t('map.search.next') + ' (Enter)',
            'aria-label': t('map.search.next'),
            disabled: hitTurns.length === 0,
            style: needle === '' || hitTurns.length === 0 ? { visibility: 'hidden' } : undefined,
            onClick: () => { step(1) },
          }, '↓'),
          h('button', {
            type: 'button',
            className: 'dtm-search-clear',
            title: t('map.search.clear'),
            'aria-label': t('map.search.clear'),
            style: query === '' ? { visibility: 'hidden' } : undefined,
            onClick: () => { setQuery('') },
          }, '×')),
        // The divider between the two regions of the bar.
        h('span', { className: 'dtm-search-divider', 'aria-hidden': 'true' }),
        // Folding is a setting with two positions, so it is a switch: the track's
        // fill and the thumb's side both show the state. Same shape as the
        // subagent switch in dsh-session-homepage, so the two read as one control.
        h('button', {
          type: 'button',
          className: 'dtm-search-fold',
          role: 'switch',
          'aria-checked': folded ? 'true' : 'false',
          'data-on': folded ? 'true' : 'false',
          title: t('map.search.fold.title'),
          onClick: () => { setFolded((previous) => !previous) },
        },
        h('span', { className: 'dtm-search-fold-track', 'aria-hidden': 'true' },
          h('span', { className: 'dtm-search-fold-thumb' })),
        h('span', { className: 'dtm-search-fold-label' }, t('map.search.fold'))),
      )

      // The panel is a sibling of the scroller, not a child, so it stays put
      // instead of scrolling away with the cards.
      //
      // The column count and gap go in as inline custom properties, overriding
      // the stylesheet defaults. They have to come from the same measurement the
      // row grouping used, or a narrow map (sidebar open, right pane open) would
      // be grouped two per row while the stylesheet still sized each card to a
      // quarter of the line, leaving the cards bunched against the left edge.
      return h('div', { className: 'dtm-root' },
        panel,
        h('div', { className: 'dtm-viewport', ref: rootRef, onScroll },
          h('div', {
            className: 'dtm-list',
            style: {
              '--dtm-columns': String(columns),
              '--dtm-gap': gapForColumns(columns),
            },
          }, rendered)))
    }

    /** Install the stylesheet once per document, keyed by a stable id. */
    function ensureStyle() {
      if (document.getElementById(STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
    }

    return {
      inject: ['slots', 'sessions', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, { zh, en, ja: en, es: en, fr: en, de: en, ru: en, pt: en }),
          'turn-map: dictionaries',
        )
        const t = ctx.locale.bind(NS)

        ctx.effect(() => {
          ensureStyle()
          return () => {
            document.getElementById(STYLE_ID)?.remove()
          }
        }, 'turn-map: stylesheet')

        // No `uiSession.provide` here: `useChat` is already a standard Session
        // hook contributed by ui-chat's own provide descriptor, so every
        // session-scope slot receives it. Declaring the same hook name again
        // throws `duplicate hook 'chat'` out of whichever plugin materializes
        // second, and ui-chat is a required boot entry — that fails web boot.
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: VIEW_ID,
          // After chat (fixed) and trajectory (10), so the map sits at the end
          // of the tab row next to any other contributed view.
          order: 30,
          locale: NS,
          label: () => t('view.label'),
          inject: (sessionId) => {
            const binding = ctx.sessions.binding(sessionId)
            const session = binding?.session
            return {
              loadThrough: (seq) => (session === undefined
                ? Promise.resolve()
                : session.loadThrough(seq)),
            }
          },
        }, TurnMapView))
      },
    }
  },
})

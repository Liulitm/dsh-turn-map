/**
 * Build `preview.html` from the stylesheet inside `client.js`.
 *
 * The preview exists to look at the map in the design workbench without loading
 * DSH. It pulls the real `CSS` constant out of the bundle and rebuilds the same
 * DOM the view renders, so what is on screen is the shipped layout rather than a
 * hand-copied mock.
 *
 * The rows and the bridge paths are built in the browser rather than here,
 * because both depend on the measured width and on where the cards land: the
 * page is written once with the widest grouping and the scripts regroup and
 * redraw from there.
 *
 * Usage: node gen-preview.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))

/** Pull the template literal assigned to `CSS` out of the bundle. */
function readCss() {
  const source = readFileSync(join(here, 'client.js'), 'utf8')
  const marker = 'const CSS = `'
  const start = source.indexOf(marker)
  if (start < 0) throw new Error('CSS constant not found in client.js')
  const from = start + marker.length
  const end = source.indexOf('`', from)
  if (end < 0) throw new Error('unterminated CSS template literal')
  return source.slice(from, end)
}

/** The turns the preview shows, mirroring a real session. */
const CARDS = [
  ['帮我看一下 dsh-synapse 这个插件是不是停更了',
    '核查结论：liangmianya/dsh-synapse 并未停更。npm 最新 0.5.10 发布于 2026-11-23T15:27:28Z。'],
  ['但是我的 DSH 版本是 0.2.2-rc.5 啊，刚才在插件管理那里安装他报不兼容',
    '本机 DSH 版本 0.2.2-rc.5。\n\n不兼容拦截逻辑在 dsh-app-boot/src/plugin-compatibility.ts。'],
  ['你之前说的撤回虚化没了，先修这个 bug', '撤回标记没读到，改成从原始事件取。'],
  ['那帮我做一个自己的插件吧，照着它的样子，但更轻一点',
    '好，那就做一个只做地图的版本：顶栏加一个「地图」标签，每轮一张卡片。'],
  ['卡片做成 synapse 那样的形状，从左到右排列',
    '卡片 310×276，圆角 12，带投影。'],
  ['为什么输入框有两个叉',
    'type="search" 自带原生清除按钮，改成 text。'],
  ['水平滚动条默认移到最右侧，并且记忆位置',
    '滚动位置存在模块作用域的 Map 里，按会话键。'],
  ['地图切回对话很卡',
    'loadThrough 会把整个历史装进 Chat 窗口，改成按需加载。'],
  ['一行放 4 个，蛇形排列',
    '四列，行间加向下的箭头。'],
  ['那这样会不会太密',
    '不会，卡片会按可用宽度自己伸缩。'],
  ['这样排列在轮次多的时候好翻吗',
    '好翻。搜索会直接滚到命中，还可以折叠掉没命中的行。'],
  ['行间的箭头能不能画成曲线',
    '可以，一条 SVG 路径，没有拼缝。'],
].map(([prompt, answer], index) => ({
  turn: index + 1,
  prompt,
  answer,
  // The route that produced this card's answer. Real sessions can switch
  // mid-conversation (proxied routes especially), so the preview varies it:
  // most turns are one route, a few show a switch, and one carries none so the
  // empty slot's reserved height is visible too.
  model: index === 6 ? 'aizex/qwen4-max'
    : index === 9 ? ''
    : 'workbuddy/deepseek-v4.1-flash',
  hit: index === 0 || index === 3 || index === 8,
  current: index === 3,
}))

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>turn-map 预览</title>
<style>
:root {
  --dsh-text-primary: #1a1a1a;
  --dsh-text-secondary: #5b6472;
  --dsh-border-subtle: rgba(0, 0, 0, 0.12);
  --dsh-border-strong: rgba(0, 0, 0, 0.24);
  --dsh-surface-raised: #ffffff;
  --dsh-surface-hover: rgba(0, 0, 0, 0.06);
  --dsh-surface-sunken: rgba(0, 0, 0, 0.02);
  --dsh-accent: #247bbf;
  --dsh-accent-soft: rgba(36, 123, 191, 0.28);
}
body {
  margin: 0;
  font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  background: #f7f8fa;
  height: 100vh;
}
/* The host skeleton the view sits inside, so the preview scrolls the way the
   real map does. Without it the panel's sticky has no scrolling ancestor and
   the preview would look right while the plugin looked wrong. */
.dtm-host { height: 100%; display: flex; flex-direction: column; overflow: hidden; }
.dtm-host-body { position: relative; display: flex; flex: 1; flex-direction: column; min-height: 0; }
.dtm-host-scroll {
  display: flex; flex: 1; flex-direction: column; min-height: 0;
  margin-right: 2px; overflow-y: auto; scrollbar-gutter: stable;
}
.dtm-host-view { display: flex; flex: 1 0 auto; flex-direction: column; min-height: auto; }
${readCss()}
</style>
</head>
<body>
<div class="dtm-host">
  <div class="dtm-host-body">
    <div class="dtm-host-scroll" id="hostScroll">
      <div class="dtm-host-view">
        <div class="dtm-root">
          <div class="dtm-search">
            <div class="dtm-search-field">
              <svg class="dtm-search-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5"></circle>
                <path d="M10.5 10.5 L14 14"></path>
              </svg>
              <input type="text" value="插件" placeholder="搜索提问和回答">
              <span class="dtm-search-count">2 / 3</span>
              <button type="button" class="dtm-search-step" title="上一处">↑</button>
              <button type="button" class="dtm-search-step" title="下一处">↓</button>
              <button type="button" class="dtm-search-clear" title="清空">×</button>
            </div>
            <span class="dtm-search-divider" aria-hidden="true"></span>
            <button type="button" class="dtm-search-fold" role="switch" aria-checked="true"
              data-on="true" title="折叠没命中的轮次">
              <span class="dtm-search-fold-track" aria-hidden="true">
                <span class="dtm-search-fold-thumb"></span>
              </span>
              <span class="dtm-search-fold-label">只显示命中</span>
            </button>
          </div>
          <div class="dtm-viewport" id="root">
            <div class="dtm-list"></div>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>
<script>
(() => {
  var CARDS = ${JSON.stringify(CARDS)}
  var list = document.querySelector('.dtm-list')

  function columnsFor(width) {
    if (width <= 480) return 1
    if (width <= 820) return 2
    if (width <= 1100) return 3
    return 4
  }

  function escape(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }

  function cardHtml(card) {
    var classes = ['dtm-card']
    if (card.hit) classes.push('dtm-card-hit')
    if (card.current) classes.push('dtm-card-current')
    if (!card.hit) classes.push('dtm-card-dim')
    var head = '<div class="dtm-head"><span class="dtm-index">\\u7b2c ' + card.turn + ' \\u8f6e</span>'
      + '<span class="dtm-prompt">' + escape(card.prompt) + '</span></div>'
      + '<div class="dtm-body">' + escape(card.answer) + '</div>'
      // The route label mirrors the shipped card: a truncating line on the
      // leading edge of the footer, opposite the go button. An unattributed
      // turn keeps the empty slot so every footer is the same height.
      + '<div class="dtm-foot">'
      + '<span class="dtm-model' + (card.model ? '' : ' dtm-model-empty') + '" title="' + escape(card.model) + '">' + escape(card.model) + '</span>'
      + '<button type="button" class="dtm-go">\\u524d\\u5f80</button></div>'
    return '<div class="' + classes.join(' ') + '" data-dtm-turn="' + card.turn + '">' + head + '</div>'
  }

  function build(columns) {
    var rows = []
    for (var start = 0; start < CARDS.length; start += columns) {
      rows.push(CARDS.slice(start, start + columns))
    }
    return rows.map(function (row, rowIndex) {
      var cells = row.map(function (card, columnIndex) {
        return cardHtml(card) + (columnIndex < row.length - 1 ? '<div class="dtm-gap"></div>' : '')
      }).join('')
      var rowHtml = '<div class="dtm-row">' + cells + '</div>'
      if (rowIndex === rows.length - 1) return rowHtml
      return rowHtml
        + '<svg class="dtm-bridge" data-dtm-bridge aria-hidden="true">'
        + '<path class="dtm-bridge-path"></path><polygon class="dtm-bridge-head"></polygon></svg>'
    }).join('')
  }

  // Mirrors the plugin's drawBridges: endpoints come from the laid-out cards, so
  // a short last row and a clamped title are handled without special cases.
  var RADIUS = 12, RUN_Y = 30, DROP_END = 52, HEAD_W = 10, HEAD_H = 8
  function drawBridges() {
    var bridges = list.querySelectorAll('[data-dtm-bridge]')
    for (var i = 0; i < bridges.length; i++) {
      var svg = bridges[i]
      var above = svg.previousElementSibling
      var below = svg.nextElementSibling
      if (!above || !below) continue
      var ca = above.querySelectorAll('.dtm-card')
      var cb = below.querySelectorAll('.dtm-card')
      if (!ca.length || !cb.length) continue
      var from = ca[0], fromLeft = from.getBoundingClientRect().left
      for (var a = 1; a < ca.length; a++) {
        var l = ca[a].getBoundingClientRect().left
        if (l > fromLeft) { fromLeft = l; from = ca[a] }
      }
      var to = cb[0], toLeft = to.getBoundingClientRect().left
      for (var b = 1; b < cb.length; b++) {
        var o = cb[b].getBoundingClientRect().left
        if (o < toLeft) { toLeft = o; to = cb[b] }
      }
      var svgLeft = svg.getBoundingClientRect().left
      var fb = from.getBoundingClientRect(), tb = to.getBoundingClientRect()
      var x1 = fb.left + fb.width / 2 - svgLeft
      var x2 = tb.left + tb.width / 2 - svgLeft
      var path, head
      if (Math.abs(x1 - x2) < RADIUS * 2) {
        path = 'M ' + x2 + ' 0 L ' + x2 + ' ' + DROP_END
        head = [x2 - HEAD_W / 2, DROP_END, x2 + HEAD_W / 2, DROP_END, x2, DROP_END + HEAD_H]
      } else {
        path = 'M ' + x1 + ' 0'
          + ' L ' + x1 + ' ' + (RUN_Y - RADIUS)
          + ' Q ' + x1 + ' ' + RUN_Y + ' ' + (x1 - RADIUS) + ' ' + RUN_Y
          + ' L ' + (x2 + RADIUS) + ' ' + RUN_Y
          + ' Q ' + x2 + ' ' + RUN_Y + ' ' + x2 + ' ' + (RUN_Y + RADIUS)
          + ' L ' + x2 + ' ' + DROP_END
        head = [x2 - HEAD_W / 2, DROP_END, x2 + HEAD_W / 2, DROP_END, x2, DROP_END + HEAD_H]
      }
      svg.querySelector('.dtm-bridge-path').setAttribute('d', path)
      svg.querySelector('.dtm-bridge-head').setAttribute('points', head.join(' '))
    }
  }

  var applied = null
  function regroup() {
    var columns = columnsFor(list.clientWidth)
    if (columns === applied) return
    applied = columns
    // The plugin writes these two as inline custom properties from its own
    // measurement; the stylesheet keeps only the pre-measurement defaults. The
    // preview has to do the same, or it would sit at four columns forever now
    // that the stylesheet no longer carries media queries.
    list.style.setProperty('--dtm-columns', String(columns))
    list.style.setProperty('--dtm-gap', columns <= 1 ? '16px' : '28px')
    list.innerHTML = build(columns)
    drawBridges()
  }

  regroup()
  if (typeof ResizeObserver === 'function') new ResizeObserver(regroup).observe(list)
  window.addEventListener('resize', regroup)
})()
</script>
</body>
</html>
`

writeFileSync(join(here, 'preview.html'), html)
console.log('wrote preview.html')

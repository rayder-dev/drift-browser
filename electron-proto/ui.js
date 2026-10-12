'use strict'
const $ = (id) => document.getElementById(id)
const addr = $('addr')

function render(s) {
  const box = $('tabs')
  box.textContent = ''
  for (const t of s.tabs) {
    const el = document.createElement('div')
    el.className = 'tab' + (t.id === s.active ? ' active' : '')
    const title = document.createElement('span')
    title.className = 't'
    title.textContent = (t.loading ? '… ' : '') + (t.title || t.url || 'New tab')
    const x = document.createElement('button')
    x.textContent = '×'
    x.onclick = (e) => { e.stopPropagation(); window.drift.closeTab(t.id) }
    el.onclick = () => window.drift.activate(t.id)
    el.append(title, x)
    box.append(el)
  }
  const plus = document.createElement('button')
  plus.id = 'newtab'
  plus.textContent = '+'
  plus.onclick = () => window.drift.newTab()
  box.append(plus)
  const cur = s.tabs.find((t) => t.id === s.active)
  if (cur) {
    $('back').disabled = !cur.canBack
    $('fwd').disabled = !cur.canForward
    if (document.activeElement !== addr) addr.value = cur.url
  }
}

$('back').onclick = () => window.drift.back()
$('fwd').onclick = () => window.drift.forward()
$('reload').onclick = () => window.drift.reload()
$('dev').onclick = () => window.drift.devtools()
addr.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { window.drift.go(addr.value); addr.blur() }
})
window.drift.onState(render)
window.drift.getState().then(render)

'use strict'
// Automated Phase 1 checks. Run: DRIFT_SELFTEST=1 npx electron .
const fs = require('fs')
const path = require('path')

const OUT = path.join(__dirname, 'out')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function waitLoad(wc, ms = 25000) {
  return new Promise((resolve) => {
    if (!wc.isLoading()) return resolve(true)
    const t = setTimeout(() => { wc.removeListener('did-stop-loading', done); resolve(false) }, ms)
    const done = () => { clearTimeout(t); resolve(true) }
    wc.once('did-stop-loading', done)
  })
}

async function run({ app, win, tm, ses, processMetrics }) {
  fs.mkdirSync(OUT, { recursive: true })
  const dlDir = path.join(OUT, 'downloads')
  fs.mkdirSync(dlDir, { recursive: true })
  process.env.DRIFT_DL_DIR = dlDir
  const results = []
  const rec = (name, ok, detail) => { results.push({ name, ok: !!ok, detail: String(detail) }); console.log(ok ? 'PASS' : 'FAIL', name, '-', detail) }
  const wcOf = (id) => tm.tabs.get(id).view.webContents
  const guard = async (name, fn) => { try { await fn() } catch (e) { rec(name, false, 'threw: ' + (e && e.message)) } }

  // 1. real site loads in tab 1
  const t1 = 1
  await guard('load example.com', async () => {
    const ok = await waitLoad(wcOf(t1))
    rec('load example.com', ok && wcOf(t1).getTitle().length > 0, wcOf(t1).getTitle())
  })

  // 2. several tabs, real sites
  const sites = ['https://en.wikipedia.org/wiki/Chromium_(web_browser)', 'https://www.youtube.com/', 'https://accounts.google.com/']
  const ids = []
  for (const s of sites) ids.push(tm.create(s))
  for (const id of ids) {
    await guard('load ' + sites[ids.indexOf(id)], async () => {
      const ok = await waitLoad(wcOf(id))
      rec('load ' + sites[ids.indexOf(id)], ok, wcOf(id).getTitle() + ' | ' + wcOf(id).getURL())
    })
  }
  rec('multiple tabs', tm.order.length >= 4, 'tabs=' + tm.order.length)

  // 3. UA + google sign-in page reachable (not "this browser is not secure")
  await guard('user agent', async () => {
    const ua = await wcOf(ids[2]).executeJavaScript('navigator.userAgent')
    rec('user agent has no Electron', !/Electron/i.test(ua), ua)
    const brands = await wcOf(ids[2]).executeJavaScript('JSON.stringify(navigator.userAgentData && navigator.userAgentData.brands)')
    rec('client hints brands', true, brands)
  })
  await guard('google login page', async () => {
    const body = await wcOf(ids[2]).executeJavaScript('document.body.innerText.slice(0,300)')
    const bad = /not secure|небезопасн|couldn.t sign you in/i.test(body)
    rec('google accounts page shows sign-in form', !bad && /sign in|войти|email|почт/i.test(body), body.replace(/\s+/g, ' ').slice(0, 120))
  })

  // 4. codecs
  await guard('codecs', async () => {
    const js = `(() => {
      const v = document.createElement('video')
      const q = (t) => ({ canPlay: v.canPlayType(t), mse: window.MediaSource ? MediaSource.isTypeSupported(t) : false })
      return JSON.stringify({
        h264: q('video/mp4; codecs="avc1.42E01E"'), aac: q('audio/mp4; codecs="mp4a.40.2"'),
        h264aac: q('video/mp4; codecs="avc1.42E01E, mp4a.40.2"'),
        vp9: q('video/webm; codecs="vp9"'), av1: q('video/mp4; codecs="av01.0.05M.08"'),
        hevc: q('video/mp4; codecs="hvc1.1.6.L93.B0"'), opus: q('audio/webm; codecs="opus"'),
      })
    })()`
    const r = JSON.parse(await wcOf(ids[0]).executeJavaScript(js))
    rec('H.264+AAC supported', r.h264aac.canPlay !== '' && r.h264aac.mse, JSON.stringify(r.h264aac))
    rec('codec matrix', true, JSON.stringify(r))
  })

  // 5. real playback of an H.264/AAC mp4
  await guard('video playback', async () => {
    const vid = tm.create('https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4')
    await waitLoad(wcOf(vid))
    await sleep(3500)
    const info = await wcOf(vid).executeJavaScript(`(() => { const v = document.querySelector('video'); if (!v) return 'no video element'; v.muted = true; v.play().catch(()=>{}); return JSON.stringify({ t: v.currentTime, w: v.videoWidth, h: v.videoHeight, err: v.error && v.error.code, paused: v.paused }) })()`)
    await sleep(2000)
    const info2 = await wcOf(vid).executeJavaScript(`(() => { const v = document.querySelector('video'); return v ? v.currentTime : -1 })()`)
    let ok = false
    try { const o = JSON.parse(info); ok = o.w > 0 && !o.err && info2 > o.t } catch { /* leave false */ }
    rec('H.264/AAC mp4 plays', ok, info + ' -> t2=' + info2)
    tm.close(vid)
  })

  // 6. WebRTC/Widevine/PiP capability probes
  await guard('probes', async () => {
    const r = await wcOf(ids[0]).executeJavaScript(`(async () => {
      const out = {}
      out.documentPiP = 'documentPictureInPicture' in window
      out.videoPiP = !!document.pictureInPictureEnabled
      out.speechSynth = 'speechSynthesis' in window
      try { await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }]); out.widevine = true } catch (e) { out.widevine = false }
      return JSON.stringify(out)
    })()`)
    rec('capability probes (PiP/Widevine)', true, r)
  })

  // 7. downloads
  await guard('download', async () => {
    const urls = [
      'https://proof.ovh.net/files/10Mb.dat',
      'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
      'https://upload.wikimedia.org/wikipedia/commons/thumb/6/63/Wikipedia-logo.png/200px-Wikipedia-logo.png',
    ]
    for (const [i, u] of urls.entries()) {
      ses.downloadURL(u)
      for (let k = 0; k < 80 && !(app.__downloads[i] && app.__downloads[i].state !== 'progressing'); k++) await sleep(250)
      const d = app.__downloads[i]
      const file = d && path.join(dlDir, d.name)
      rec('download ' + u.split('/').pop(), d && d.state === 'completed' && fs.existsSync(file) && fs.statSync(file).size > 0, JSON.stringify(d))
    }
  })

  // 8. devtools
  await guard('devtools', async () => {
    const wc = wcOf(ids[0])
    wc.openDevTools({ mode: 'detach' })
    await sleep(1500)
    rec('devtools opens', wc.isDevToolsOpened(), 'opened=' + wc.isDevToolsOpened())
    wc.closeDevTools()
  })

  // 9. CDP via debugger (needed for early-document scripts, UA metadata, lifecycle)
  await guard('cdp', async () => {
    const wc = wcOf(ids[0])
    wc.debugger.attach('1.3')
    const tree = await wc.debugger.sendCommand('Page.getFrameTree')
    rec('CDP attach + Page.getFrameTree', !!tree.frameTree, tree.frameTree.frame.url)
    await wc.debugger.sendCommand('Page.enable')
    await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__driftInit = 1', runImmediately: false })
    await wc.reload()
    await waitLoad(wc)
    const marker = await wc.executeJavaScript('window.__driftInit')
    rec('CDP script runs in main world before page', marker === 1, 'marker=' + marker)
    wc.debugger.detach()
  })

  // 10. suspension equivalent: freeze a background tab
  await guard('freeze', async () => {
    const wc = wcOf(ids[1])
    wc.debugger.attach('1.3')
    await wc.debugger.sendCommand('Page.enable')
    await wc.debugger.sendCommand('Page.setWebLifecycleState', { state: 'frozen' })
    await sleep(1500)
    const hb = await Promise.race([wc.executeJavaScript('1').then(() => 'ran'), sleep(2000).then(() => 'blocked')])
    rec('Page.setWebLifecycleState frozen accepted', true, 'js while frozen: ' + hb)
    await wc.debugger.sendCommand('Page.setWebLifecycleState', { state: 'active' })
    wc.debugger.detach()
  })

  // 11. UI isolation: tab pages must not see the browser API or Node
  await guard('isolation', async () => {
    const r = await wcOf(ids[0]).executeJavaScript('JSON.stringify({ drift: typeof window.drift, require: typeof require, process: typeof process })')
    rec('tab page has no drift/require/process', r === '{"drift":"undefined","require":"undefined","process":"undefined"}', r)
  })

  // 12. task manager data
  await guard('metrics', async () => {
    const m = processMetrics()
    const mapped = m.filter((p) => p.tab)
    rec('app metrics map pid -> tab title', mapped.length >= 3, `processes=${m.length}, mapped to tabs=${mapped.length}`)
    fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(m, null, 2))
  })

  // 13. tab close/activate
  await guard('tab ops', async () => {
    const n = tm.order.length
    tm.close(ids[2])
    tm.activate(ids[0])
    rec('close + activate tab', tm.order.length === n - 1 && tm.active === ids[0], `tabs ${n} -> ${tm.order.length}`)
  })

  // 14. screenshots
  await guard('screenshots', async () => {
    const ui = await win.contentView.children[0].webContents.capturePage()
    fs.writeFileSync(path.join(OUT, 'ui.png'), ui.toPNG())
    const pg = await wcOf(ids[0]).capturePage()
    fs.writeFileSync(path.join(OUT, 'page.png'), pg.toPNG())
    rec('capturePage', ui.getSize().width > 0 && pg.getSize().width > 0, `ui=${ui.getSize().width}x${ui.getSize().height} page=${pg.getSize().width}x${pg.getSize().height}`)
  })

  fs.writeFileSync(path.join(__dirname, 'selftest.json'), JSON.stringify(results, null, 2))
  console.log(`DONE ${results.filter((r) => r.ok).length}/${results.length} passed`)
  app.exit(0)
}

module.exports = { run }

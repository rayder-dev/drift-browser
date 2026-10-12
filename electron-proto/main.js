'use strict'
// Phase 1 prototype: BaseWindow + one WebContentsView per tab + chrome UI view.
// Throwaway code to answer "does Electron carry the browser", not the final architecture.
const { app, BaseWindow, WebContentsView, session, ipcMain } = require('electron')
const path = require('path')

const UI_FILE = path.join(__dirname, 'ui.html')
const UI_URL = require('url').pathToFileURL(UI_FILE).href
const CHROME_H = 82
const SELFTEST = process.env.DRIFT_SELFTEST === '1'

// Google rejects sign-in from embedded browsers that say "Electron" in the UA.
const stripUa = (ua) => ua.replace(/\s*Electron\/\S+/, '').replace(new RegExp(`\\s*${app.getName()}/\\S+`), '')

let win, chromeView, tm

class TabManager {
  constructor() {
    this.tabs = new Map()
    this.order = []
    this.active = null
    this.nextId = 1
  }
  create(url) {
    const id = this.nextId++
    const view = new WebContentsView({
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    const wc = view.webContents
    const tab = { id, view, title: 'New tab', url: url || '', loading: false }
    this.tabs.set(id, tab)
    this.order.push(id)
    const push = () => this.push()
    wc.on('page-title-updated', (_e, t) => { tab.title = t; push() })
    wc.on('did-start-loading', () => { tab.loading = true; push() })
    wc.on('did-stop-loading', () => { tab.loading = false; push() })
    wc.on('did-navigate', (_e, u) => { tab.url = u; push() })
    wc.on('did-navigate-in-page', (_e, u) => { tab.url = u; push() })
    wc.setWindowOpenHandler(({ url: u }) => { this.create(u); return { action: 'deny' } })
    wc.on('will-navigate', (e, u) => { if (!/^(https?|about):/i.test(u)) e.preventDefault() })
    this.activate(id)
    if (url) wc.loadURL(url)
    return id
  }
  activate(id) {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (this.active && this.tabs.has(this.active)) win.contentView.removeChildView(this.tabs.get(this.active).view)
    this.active = id
    win.contentView.addChildView(tab.view)
    this.layout()
    tab.view.webContents.focus()
    this.push()
  }
  close(id) {
    const tab = this.tabs.get(id)
    if (!tab) return
    const idx = this.order.indexOf(id)
    if (this.active === id) win.contentView.removeChildView(tab.view)
    tab.view.webContents.close()
    this.tabs.delete(id)
    this.order.splice(idx, 1)
    if (this.active === id) {
      this.active = null
      const next = this.order[Math.min(idx, this.order.length - 1)]
      if (next) this.activate(next)
      else this.create('https://example.com')
    }
    this.push()
  }
  layout() {
    const { width, height } = win.getContentBounds()
    chromeView.setBounds({ x: 0, y: 0, width, height: CHROME_H })
    const tab = this.tabs.get(this.active)
    if (tab) tab.view.setBounds({ x: 0, y: CHROME_H, width, height: Math.max(0, height - CHROME_H) })
  }
  state() {
    return {
      active: this.active,
      tabs: this.order.map((id) => {
        const t = this.tabs.get(id)
        const wc = t.view.webContents
        return { id, title: t.title, url: t.url, loading: t.loading, canBack: wc.navigationHistory.canGoBack(), canForward: wc.navigationHistory.canGoForward() }
      }),
    }
  }
  push() {
    if (chromeView && !chromeView.webContents.isDestroyed()) chromeView.webContents.send('tabs:state', this.state())
  }
}

function normalizeAddress(raw) {
  const s = String(raw).trim()
  if (!s) return null
  if (/^https?:\/\//i.test(s)) return s
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(s)) return 'https://' + s
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(s)
}

// Every IPC message: sender must be the browser UI frame itself, nothing else.
function trusted(e) {
  return e.senderFrame && e.senderFrame.url === UI_URL && e.sender === chromeView.webContents
}
function handle(channel, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!trusted(e)) throw new Error('untrusted sender: ' + channel)
    return fn(...args)
  })
}

function setupIpc() {
  const num = (v) => { if (!Number.isInteger(v)) throw new Error('bad id'); return v }
  handle('tab:new', (u) => tm.create(u ? normalizeAddress(u) : 'https://example.com'))
  handle('tab:close', (id) => tm.close(num(id)))
  handle('tab:activate', (id) => tm.activate(num(id)))
  handle('tab:go', (raw) => {
    const url = normalizeAddress(raw)
    if (url) tm.tabs.get(tm.active)?.view.webContents.loadURL(url)
  })
  handle('tab:back', () => tm.tabs.get(tm.active)?.view.webContents.navigationHistory.goBack())
  handle('tab:forward', () => tm.tabs.get(tm.active)?.view.webContents.navigationHistory.goForward())
  handle('tab:reload', () => tm.tabs.get(tm.active)?.view.webContents.reload())
  handle('tab:devtools', () => tm.tabs.get(tm.active)?.view.webContents.openDevTools({ mode: 'detach' }))
  handle('tabs:get', () => tm.state())
  handle('metrics', () => processMetrics())
}

function processMetrics() {
  const byPid = new Map()
  for (const t of tm.tabs.values()) byPid.set(t.view.webContents.getOSProcessId(), t.title)
  return app.getAppMetrics().map((m) => ({
    pid: m.pid, type: m.type, name: m.name || '', tab: byPid.get(m.pid) || null,
    cpu: Math.round(m.cpu.percentCPUUsage * 10) / 10,
    memMB: Math.round(m.memory.workingSetSize / 1024),
  }))
}

function setupDownloads(ses) {
  ses.on('will-download', (_e, item) => {
    const dir = process.env.DRIFT_DL_DIR || app.getPath('downloads')
    item.setSavePath(path.join(dir, item.getFilename()))
    const rec = { name: item.getFilename(), total: item.getTotalBytes(), got: 0, state: 'progressing' }
    app.__downloads.push(rec)
    item.on('updated', (_ev, st) => { rec.got = item.getReceivedBytes(); rec.state = st })
    item.once('done', (_ev, st) => { rec.got = item.getReceivedBytes(); rec.state = st })
  })
}

async function main() {
  app.__downloads = []
  await app.whenReady()
  const ses = session.defaultSession
  ses.setUserAgent(stripUa(ses.getUserAgent()))
  setupDownloads(ses)

  win = new BaseWindow({ width: 1280, height: 860, title: 'Drift (Electron proto)' })
  chromeView = new WebContentsView({
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  })
  chromeView.webContents.on('will-navigate', (e) => e.preventDefault())
  chromeView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.contentView.addChildView(chromeView)
  tm = new TabManager()
  setupIpc()
  win.on('resize', () => tm.layout())
  await chromeView.webContents.loadFile(UI_FILE)
  tm.create('https://example.com')
  if (SELFTEST) require('./selftest').run({ app, win, tm, ses, processMetrics }).catch((e) => { console.error(e); app.exit(1) })
}

app.on('window-all-closed', () => app.quit())
main()

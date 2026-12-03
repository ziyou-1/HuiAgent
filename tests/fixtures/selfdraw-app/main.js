/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
const { app, BrowserWindow } = require('electron')
const { join } = require('node:path')

function createWindow() {
  const win = new BrowserWindow({
    width: 960,
    height: 640,
    minWidth: 760,
    minHeight: 520,
    title: 'HuiAgent 自绘测试应用',
    backgroundColor: '#111821',
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true
    }
  })
  win.removeMenu()
  win.loadFile(join(__dirname, 'index.html'))
}

app.whenReady().then(createWindow)
app.on('window-all-closed', () => app.quit())

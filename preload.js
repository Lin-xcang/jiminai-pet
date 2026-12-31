'use strict'
// Narrow bridge between the pet page and the main process.

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('petApi', {
  onInit(callback) {
    ipcRenderer.on('pet:init', (_event, payload) => callback(payload))
  },
  onSkin(callback) {
    ipcRenderer.on('pet:skin', (_event, payload) => callback(payload))
  },
  onLayout(callback) {
    ipcRenderer.on('pet:layout', (_event, payload) => callback(payload))
  },
  onState(callback) {
    ipcRenderer.on('pet:state', (_event, payload) => callback(payload))
  },
  onLook(callback) {
    ipcRenderer.on('pet:look', (_event, payload) => callback(payload))
  },
  onInteract(callback) {
    ipcRenderer.on('pet:interact', () => callback())
  },
  setIgnoreMouse(ignore) {
    ipcRenderer.send('pet:ignore-mouse', Boolean(ignore))
  },
  dragStart(point) {
    ipcRenderer.send('pet:drag-start', { x: point.x, y: point.y })
  },
  dragEnd() {
    ipcRenderer.send('pet:drag-end')
  },
  dragCancel() {
    ipcRenderer.send('pet:drag-cancel')
  },
  resize(delta) {
    ipcRenderer.send('pet:resize', delta)
  },
  contextMenu() {
    ipcRenderer.send('pet:context-menu')
  },
  queryAgyQuota() {
    ipcRenderer.send('pet:query-agy-quota')
  },
  settingsLoad() {
    return ipcRenderer.invoke('settings:load')
  },
  settingsSave(payload) {
    return ipcRenderer.invoke('settings:save', payload)
  },
  settingsReset() {
    return ipcRenderer.invoke('settings:reset-overrides')
  },
  agyQuotaStatus() {
    return ipcRenderer.invoke('agy:quota-status')
  },
  agyQuotaRefresh(options) {
    return ipcRenderer.invoke('agy:quota-refresh', options)
  },
  agentBridgeStatus() {
    return ipcRenderer.invoke('agent:status')
  },
  agentHookInstall(agentId, port) {
    return ipcRenderer.invoke('agent:install', { agentId, port })
  },
  agentHookUninstall(agentId) {
    return ipcRenderer.invoke('agent:uninstall', { agentId })
  },
  agentHookSnippet(agentId, port) {
    return ipcRenderer.invoke('agent:snippet', { agentId, port })
  },
  agentSimulate(payload) {
    return ipcRenderer.invoke('agent:simulate', payload)
  },
  focusAgent(payload) {
    return ipcRenderer.invoke('agent:focus', payload)
  },
  settingsClose() {
    ipcRenderer.send('settings:close')
  },
})

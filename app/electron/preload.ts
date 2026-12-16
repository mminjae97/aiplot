import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { AiplotBridge, ExportTargetRequest, ServerState } from '../src/api/bridge'

// The renderer reaches the local server only through this: port + token (§3).
const bridge: AiplotBridge = {
  server: {
    get: () => ipcRenderer.invoke('server:get') as Promise<ServerState>,
    retry: () => ipcRenderer.invoke('server:retry') as Promise<void>,
    onChange: (listener) => {
      const handler = (_event: IpcRendererEvent, state: ServerState): void => {
        listener(state)
      }
      ipcRenderer.on('server:state', handler)
      return () => {
        ipcRenderer.removeListener('server:state', handler)
      }
    },
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize') as Promise<void>,
    close: () => ipcRenderer.invoke('window:close') as Promise<void>,
  },
  dialog: {
    pickModel: () => ipcRenderer.invoke('dialog:pick-model') as Promise<string | null>,
    pickFolder: () => ipcRenderer.invoke('dialog:pick-folder') as Promise<string | null>,
    exportTarget: (request: ExportTargetRequest) =>
      ipcRenderer.invoke('dialog:export-target', request) as Promise<string | null>,
    backupTarget: (name: string) =>
      ipcRenderer.invoke('dialog:backup-target', name) as Promise<string | null>,
    pickBackup: () => ipcRenderer.invoke('dialog:pick-backup') as Promise<string | null>,
  },
  clipboard: {
    writeText: (text: string) => ipcRenderer.invoke('clipboard:write-text', text) as Promise<void>,
  },
}

contextBridge.exposeInMainWorld('aiplot', bridge)

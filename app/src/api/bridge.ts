// What preload exposes as window.aiplot (§3 preload.ts: port + token). Shared by electron/ and
// the renderer, so it holds types only.

/** Local server connection as Electron's supervisor sees it (§13). */
export type ServerState =
  | { status: 'starting'; restarts: number }
  | { status: 'ready'; baseUrl: string; token: string; restarts: number }
  // missing: no server executable; failed: it stopped or hung more than 3 times in a row.
  // detail: the last lines the server printed (or its exit code) when it exited on its own.
  | { status: 'error'; reason: 'missing' | 'failed'; restarts: number; detail?: string }

export interface AiplotBridge {
  server: {
    get(): Promise<ServerState>
    /** Resets the restart budget and starts the server again ("다시 시도"). */
    retry(): Promise<void>
    /** Returns the unsubscribe function. */
    onChange(listener: (state: ServerState) => void): () => void
  }
  /** The top bar is the title bar (§12): its own window buttons. The window is always
   * maximized, so there is none to maximize or restore it. */
  window: {
    minimize(): Promise<void>
    close(): Promise<void>
  }
  /** OS dialogs: files the user already has (S0-1), where an export or a backup goes, and
   * which backup to take in (§11); null when cancelled. */
  dialog: {
    pickModel(): Promise<string | null>
    pickFolder(): Promise<string | null>
    exportTarget(request: ExportTargetRequest): Promise<string | null>
    /** name: the file's suggested name, without .aiplot. */
    backupTarget(name: string): Promise<string | null>
    pickBackup(): Promise<string | null>
  }
  /** The system clipboard (플랫폼 복사, §11). */
  clipboard: {
    writeText(text: string): Promise<void>
  }
}

/** merged: a file to save (an existing one is replaced, the OS dialog asks first); each: a
 * folder for one file per chapter. name: the file's suggested name, without its extension. */
export type ExportTargetRequest = {
  format: 'txt' | 'docx'
  layout: 'merged' | 'each'
  name: string
}

declare global {
  interface Window {
    aiplot: AiplotBridge
  }
}

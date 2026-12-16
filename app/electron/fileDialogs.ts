// The OS dialogs for files leaving or entering the data dir (§11): where an export or a backup
// goes, and which backup to take in. Kept apart from main.ts so they are tested without
// Electron.
import { join } from 'node:path'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import type { ExportTargetRequest } from '../src/api/bridge'

const FORMATS = new Set(['txt', 'docx'])
const LAYOUTS = new Set(['merged', 'each'])

/** The renderer's request, checked: IPC arguments are only what the sender says they are. */
export function parseExportTarget(value: unknown): ExportTargetRequest | null {
  if (typeof value !== 'object' || value === null) return null
  const { format, layout, name } = value as Record<string, unknown>
  if (typeof format !== 'string' || !FORMATS.has(format)) return null
  if (typeof layout !== 'string' || !LAYOUTS.has(layout)) return null
  if (typeof name !== 'string') return null
  return {
    format: format as ExportTargetRequest['format'],
    layout: layout as ExportTargetRequest['layout'],
    name,
  }
}

/** A name Windows takes: reserved characters as spaces, no trailing dot or space, no device
 * name (the server names chapter files by the same rules). */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
  cleaned = cleaned
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  if (cleaned === '' || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(cleaned)) {
    cleaned = `_${cleaned}`
  }
  return cleaned.slice(0, 150)
}

export type ExportDialog =
  { kind: 'save'; options: SaveDialogOptions } | { kind: 'folder'; options: OpenDialogOptions }

/** merged: save one file, suggested by the work's title; each: pick a folder. Both open where
 * the last export went, else in Documents. */
export function exportDialog(
  request: ExportTargetRequest,
  folder: string,
  titles: { file: string; folder: string },
): ExportDialog {
  if (request.layout === 'each') {
    return {
      kind: 'folder',
      options: {
        title: titles.folder,
        defaultPath: folder,
        properties: ['openDirectory', 'createDirectory'],
      },
    }
  }
  const extension = request.format
  return {
    kind: 'save',
    options: {
      title: titles.file,
      defaultPath: join(folder, `${safeFileName(request.name)}.${extension}`),
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      properties: ['showOverwriteConfirmation'],
    },
  }
}

const BACKUP_FILTERS = [{ name: 'Aiplot', extensions: ['aiplot'] }]

/** A backup is saved by name, `{title}_{YYYY-MM-DD}.aiplot` (§11). */
export function backupDialog(name: unknown, folder: string, title: string): SaveDialogOptions {
  if (typeof name !== 'string') throw new Error('bad backup name')
  return {
    title,
    defaultPath: join(folder, `${safeFileName(name)}.aiplot`),
    filters: BACKUP_FILTERS,
    properties: ['showOverwriteConfirmation'],
  }
}

/** Which backup to take in: one .aiplot file. */
export function pickBackupDialog(folder: string, title: string): OpenDialogOptions {
  return { title, defaultPath: folder, filters: BACKUP_FILTERS, properties: ['openFile'] }
}

import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { ApiRequestError, api } from '../api/client'
import { strings } from '../strings'
import type { BackupResult, Work } from '../types'
import { useModalKeys } from './useModalKeys'

type Props = {
  work: Work
  onClose: () => void
}

const text = strings.backup

/** The file the save dialog suggests (§11): `{title}_{YYYY-MM-DD}`, today's local date. */
export function backupName(title: string, today: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = `${String(today.getFullYear())}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
  return `${title}_${date}`
}

/** A file size as people read it: 845 KB, 12.3 MB. */
export function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function errorText(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.code === 'BACKUP_PATH_INVALID') return text.pathInvalid
    if (error.code === 'BACKUP_WRITE_FAILED') return text.writeFailed
  }
  return text.failed
}

/** 백업 생성 (§11): user-initiated only; the OS dialog picks the file, the page shows its path
 * and size. */
export function BackupDialog({ work, onClose }: Props) {
  const box = useRef<HTMLElement>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const run = useMutation({
    mutationFn: async (): Promise<BackupResult | null> => {
      const path = await window.aiplot.dialog.backupTarget(backupName(work.title, new Date()))
      return path === null ? null : api.createBackup(work.id, path)
    },
  })
  const done = run.data ?? null
  // Not closed while the file is written: its answer would land in a dialog no longer there.
  const close = () => {
    if (!run.isPending) onClose()
  }
  useModalKeys(box, close, primary)
  useEffect(() => {
    if (done) primary.current?.focus()
  }, [done])

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <section
        ref={box}
        tabIndex={-1}
        className="export-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="backup-title"
      >
        <h2 id="backup-title">{text.title}</h2>
        {done ? (
          <>
            <p className="export-done" role="status">
              {text.done}
            </p>
            <ul className="export-files">
              <li>{done.path}</li>
              <li>{text.size(sizeText(done.bytes))}</li>
            </ul>
            <div className="new-book-actions">
              <button ref={primary} type="button" className="paper-button" onClick={onClose}>
                {text.close}
              </button>
            </div>
          </>
        ) : (
          <>
            <p>{text.what}</p>
            <p className="export-note">{text.where}</p>
            <p className="new-book-error" role="alert">
              {run.isError ? errorText(run.error) : null}
            </p>
            <div className="new-book-actions">
              <button
                type="button"
                className="paper-button"
                onClick={onClose}
                disabled={run.isPending}
              >
                {text.close}
              </button>
              <button
                ref={primary}
                type="button"
                className="paper-button"
                data-primary
                disabled={run.isPending}
                aria-busy={run.isPending}
                onClick={() => {
                  run.mutate()
                }}
              >
                {run.isPending && <span className="spinner" aria-hidden="true" />}
                {text.save}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  )
}

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type SubmitEvent, useRef, useState } from 'react'
import { ApiRequestError, api } from '../api/client'
import { strings } from '../strings'
import type { Work } from '../types'
import { useModalKeys } from './useModalKeys'
import { cleanTitle, titleTooLong } from './workTitle'

type Props = {
  onClose: () => void
  onCreated: (work: Work) => void
}

function importErrorText(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.code === 'BACKUP_INVALID' || error.code === 'BACKUP_PATH_INVALID') {
      return strings.backup.importInvalid
    }
    if (error.code === 'BACKUP_TOO_NEW') return strings.backup.importTooNew
  }
  return strings.backup.importFailed
}

function errorText(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.code === 'TITLE_EMPTY') return strings.newBook.titleEmpty
    if (error.code === 'TITLE_TOO_LONG') return strings.newBook.titleTooLong
  }
  return strings.newBook.failed
}

/** "새로 만들기" asks for the title only (§12 S0); the book then opens to its contents. A backup
 * can be taken in instead (§11 "백업 파일에서 가져오기"): it opens the same way. */
export function NewBookDialog({ onClose, onCreated }: Props) {
  const [title, setTitle] = useState('')
  const box = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const queryClient = useQueryClient()
  const create = useMutation({
    mutationFn: api.createWork,
    // The new book joins the shelf even if the dialog was closed meanwhile.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['works'] }),
  })

  const take = useMutation({
    mutationFn: async (): Promise<Work | null> => {
      const path = await window.aiplot.dialog.pickBackup()
      return path === null ? null : api.importBackup(path)
    },
    onSuccess: (work) => {
      if (work) return queryClient.invalidateQueries({ queryKey: ['works'] })
    },
  })
  const busy = create.isPending || take.isPending

  // Esc closes, Tab stays inside; the focus goes back to where it was (the "+" book). Not
  // while a backup is taken in: the new book would open unasked after the dialog went.
  useModalKeys(
    box,
    () => {
      if (!take.isPending) onClose()
    },
    input,
  )

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    // Per-call callbacks are dropped after unmount: closing before the answer stays closed.
    create.mutate({ title }, { onSuccess: onCreated })
  }
  const clean = cleanTitle(title)
  // Checked here too, by the server's rules, so the common cases never wait on it.
  const local = titleTooLong(clean) ? strings.newBook.titleTooLong : null
  const message =
    local ??
    (create.isError ? errorText(create.error) : take.isError ? importErrorText(take.error) : null)

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !take.isPending) onClose()
      }}
    >
      <form
        ref={box}
        className="new-book"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-book-title"
        onSubmit={submit}
      >
        <h2 id="new-book-title">{strings.newBook.title}</h2>
        <label htmlFor="new-book-input">{strings.newBook.label}</label>
        <input
          id="new-book-input"
          ref={input}
          value={title}
          placeholder={strings.newBook.placeholder}
          aria-invalid={message !== null}
          aria-describedby={message ? 'new-book-error' : undefined}
          onChange={(event) => {
            setTitle(event.target.value)
            // Never while one runs: a reset would drop its answer (the book would not open).
            if (!create.isPending) create.reset()
            if (!take.isPending) take.reset()
          }}
        />
        <p className="new-book-error" id="new-book-error" role="alert">
          {message}
        </p>
        <div className="new-book-actions">
          <button
            type="button"
            className="paper-button new-book-import"
            disabled={busy}
            aria-busy={take.isPending}
            onClick={() => {
              create.reset()
              // Per-call callbacks are dropped after unmount, as for 만들기.
              take.mutate(undefined, {
                onSuccess: (work) => {
                  if (work) onCreated(work)
                },
              })
            }}
          >
            {take.isPending && <span className="spinner" aria-hidden="true" />}
            {strings.backup.importButton}
          </button>
          <button
            type="button"
            className="paper-button"
            onClick={onClose}
            disabled={take.isPending}
          >
            {strings.newBook.cancel}
          </button>
          <button
            type="submit"
            className="paper-button"
            data-primary
            disabled={clean === '' || local !== null || busy}
            aria-busy={create.isPending}
          >
            {create.isPending && <span className="spinner" aria-hidden="true" />}
            {strings.newBook.create}
          </button>
        </div>
      </form>
    </div>
  )
}

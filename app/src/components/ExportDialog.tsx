import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ApiRequestError, api } from '../api/client'
import { strings } from '../strings'
import type {
  ExportedChapter,
  ExportFormat,
  ExportLayout,
  ExportRequest,
  ExportResult,
  Work,
} from '../types'
import {
  charsOf,
  exportRows,
  layoutFor,
  picked,
  savedFormat,
  saveFormat,
  suggestedName,
} from './exportModel'
import { useManuscriptJobs } from './useManuscriptJobs'
import { useModalKeys } from './useModalKeys'

type Props = {
  work: Work
  onClose: () => void
}

type Done =
  | { kind: 'copy'; chapters: ExportedChapter[]; at: number; failed: boolean }
  | { kind: 'saved'; files: string[]; chars: number }

const text = strings.exportDialog
const number = new Intl.NumberFormat('ko-KR')
const FORMATS: readonly ExportFormat[] = ['copy', 'txt', 'docx']

function errorText(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.code === 'EXPORT_CHAPTERS_INVALID') return text.chaptersChanged
    if (error.code === 'EXPORT_PATH_INVALID') return text.pathInvalid
    if (error.code === 'EXPORT_WRITE_FAILED') return text.writeFailed
  }
  return text.failed
}

/** 원고 내보내기 (§11): pick finished chapters, a format, and where files go (OS dialog);
 * 플랫폼 복사 puts one chapter at a time on the clipboard. */
export function ExportDialog({ work, onClose }: Props) {
  const box = useRef<HTMLElement>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const queryClient = useQueryClient()
  const chapters = useQuery({
    queryKey: ['chapters', work.id],
    queryFn: () => api.listChapters(work.id),
  })
  const jobs = useManuscriptJobs(work.id, true)
  const rows = exportRows(chapters.data?.chapters ?? [], jobs.data?.jobs ?? [])
  const ready = rows.filter((row) => row.state === 'ready')
  // Every finished chapter is picked until the user changes the pick.
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null)
  const ids = chosen ?? new Set(ready.map((row) => row.chapter.id))
  const selected = picked(rows, ids)
  const [format, setFormat] = useState<ExportFormat>(savedFormat)
  const [layoutChoice, setLayoutChoice] = useState<ExportLayout>('merged')
  const layout = layoutFor(selected, layoutChoice)
  const [done, setDone] = useState<Done | null>(null)

  const copy = async (chapters: ExportedChapter[], at: number) => {
    let failed = false
    try {
      await window.aiplot.clipboard.writeText(chapters[at]?.text ?? '')
    } catch {
      failed = true
    }
    setDone({ kind: 'copy', chapters, at, failed })
  }

  const run = useMutation({
    mutationFn: async (): Promise<ExportResult | null> => {
      const [first, ...rest] = selected.map((chapter) => chapter.id)
      if (first === undefined) return null
      const body = { chapters: [first, ...rest] satisfies ExportRequest['chapters'], format }
      if (format === 'copy') return api.exportChapters(work.id, body)
      const path = await window.aiplot.dialog.exportTarget({
        format,
        layout,
        name: suggestedName(work.title, selected),
      })
      if (path === null) return null
      return api.exportChapters(work.id, { ...body, layout, path })
    },
    onSuccess: async (result) => {
      if (result === null) return
      saveFormat(format)
      if (format === 'copy') await copy(result.chapters, 0)
      else setDone({ kind: 'saved', files: result.files, chars: result.chars })
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.code === 'EXPORT_CHAPTERS_INVALID') {
        void queryClient.invalidateQueries({ queryKey: ['chapters', work.id] })
      }
    },
  })

  // Not closed while an export runs: its answer would land in a dialog no longer there.
  const close = () => {
    if (!run.isPending) onClose()
  }
  // The box takes the focus at once (the button may still be waiting for the chapters), the
  // button once it can be pressed, if the focus has not moved on meanwhile.
  useModalKeys(box, close, box)
  const canRun = selected.length > 0 && !run.isPending
  const primed = useRef(false)
  useEffect(() => {
    if (primed.current || !canRun || done) return
    primed.current = true
    if (document.activeElement === box.current) primary.current?.focus()
  }, [canRun, done])
  // The buttons change with the step: the focus goes to the new one (else the box).
  useEffect(() => {
    if (done) (primary.current ?? box.current)?.focus()
  }, [done])

  const toggle = (id: string) => {
    const next = new Set(ids)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setChosen(next)
    run.reset()
  }
  const allPicked = ready.length > 0 && ready.every((row) => ids.has(row.chapter.id))

  const backdrop = (body: ReactNode) => (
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
        aria-labelledby="export-title"
      >
        <h2 id="export-title">{text.title}</h2>
        {body}
      </section>
    </div>
  )

  if (done?.kind === 'copy') {
    const current = done.chapters[done.at]
    const next = done.chapters[done.at + 1]
    return backdrop(
      <>
        <p className="export-done" role="status">
          {current &&
            (done.failed
              ? text.copyFailed(current.number)
              : text.copied(current.number, number.format(current.chars)))}
        </p>
        <p className="export-note">{next ? text.pasteHint : text.copiedAll}</p>
        <div className="new-book-actions">
          <button type="button" className="paper-button" onClick={onClose}>
            {text.close}
          </button>
          {(next ?? done.failed) && (
            <button
              ref={primary}
              type="button"
              className="paper-button"
              data-primary
              onClick={() => {
                void copy(done.chapters, done.failed ? done.at : done.at + 1)
              }}
            >
              {done.failed || !next ? text.copyAgain : text.copyNext(next.number)}
            </button>
          )}
        </div>
      </>,
    )
  }

  if (done?.kind === 'saved') {
    return backdrop(
      <>
        <p className="export-done" role="status">
          {text.saved(done.files.length, number.format(done.chars))}
        </p>
        <ul className="export-files">
          {done.files.map((file) => (
            <li key={file}>{file}</li>
          ))}
        </ul>
        <div className="new-book-actions">
          <button ref={primary} type="button" className="paper-button" onClick={onClose}>
            {text.close}
          </button>
        </div>
      </>,
    )
  }

  const message = run.isError ? errorText(run.error) : null
  return backdrop(
    <>
      {chapters.isError ? (
        <p className="new-book-error" role="alert">
          {text.loadFailed}
        </p>
      ) : rows.length === 0 ? (
        <p className="export-note">{chapters.isPending ? text.loading : text.none}</p>
      ) : (
        <fieldset className="export-chapters" disabled={run.isPending}>
          <legend>{text.chapters}</legend>
          <label className="export-all">
            <input
              type="checkbox"
              checked={allPicked}
              disabled={ready.length === 0}
              onChange={() => {
                setChosen(allPicked ? new Set() : new Set(ready.map((row) => row.chapter.id)))
                run.reset()
              }}
            />
            {text.selectAll}
          </label>
          <ul>
            {rows.map(({ chapter, state }) => (
              <li key={chapter.id} data-state={state}>
                <label>
                  <input
                    type="checkbox"
                    checked={state === 'ready' && ids.has(chapter.id)}
                    disabled={state !== 'ready'}
                    onChange={() => {
                      toggle(chapter.id)
                    }}
                  />
                  <span>{text.chapter(chapter.number)}</span>
                  <span className="export-chars">
                    {state === 'ready'
                      ? text.chars(number.format(chapter.chars))
                      : state === 'writing'
                        ? text.writing
                        : text.unfinished}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <p className="export-summary" aria-live="polite">
        {text.summary(selected.length, number.format(charsOf(selected)))}
      </p>
      <fieldset className="export-options" disabled={run.isPending}>
        <legend>{text.format}</legend>
        {FORMATS.map((option) => (
          <label key={option}>
            <input
              type="radio"
              name="export-format"
              checked={format === option}
              onChange={() => {
                setFormat(option)
                run.reset()
              }}
            />
            {text.formats[option]}
          </label>
        ))}
        <label data-later>
          <input type="radio" name="export-format" disabled />
          {text.hwpx}
        </label>
      </fieldset>
      {format !== 'copy' && selected.length > 1 && (
        <fieldset className="export-options" disabled={run.isPending}>
          <legend>{text.layout}</legend>
          {(['merged', 'each'] as const).map((option) => (
            <label key={option}>
              <input
                type="radio"
                name="export-layout"
                checked={layoutChoice === option}
                onChange={() => {
                  setLayoutChoice(option)
                  run.reset()
                }}
              />
              {text.layouts[option]}
            </label>
          ))}
        </fieldset>
      )}
      <p className="new-book-error" role="alert">
        {message}
      </p>
      <div className="new-book-actions">
        <button type="button" className="paper-button" onClick={onClose} disabled={run.isPending}>
          {text.close}
        </button>
        <button
          ref={primary}
          type="button"
          className="paper-button"
          data-primary
          disabled={!canRun}
          aria-busy={run.isPending}
          onClick={() => {
            run.mutate()
          }}
        >
          {run.isPending && <span className="spinner" aria-hidden="true" />}
          {format === 'copy' ? text.copy : text.save}
        </button>
      </div>
    </>,
  )
}

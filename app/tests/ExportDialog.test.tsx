import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExportTargetRequest, ServerState } from '../src/api/bridge'
import { ExportDialog } from '../src/components/ExportDialog'
import { useServer } from '../src/stores/server'
import { strings } from '../src/strings'
import type { Chapter, ExportResult, Job, Work } from '../src/types'
import { NO_DIALOGS } from './serverFixtures'

const READY: ServerState = {
  status: 'ready',
  baseUrl: 'http://127.0.0.1:9100',
  token: 'tok',
  restarts: 0,
}

const WORK: Work = {
  id: 'w_1',
  title: '이름 없는 기사의 노래',
  stage: 3,
  locked_stage: 2,
  last_item: 'writing',
  color: null,
  cover_id: null,
  updated_at: '2026-11-08T00:00:00.000Z',
}

const text = strings.exportDialog

function chapter(number: number, written: boolean, chars = 5000): Chapter {
  return {
    id: `ch_${String(number)}`,
    plan_id: 'pl_1',
    episode_id: 'c_ep1',
    number,
    target_chars: 5500,
    read: false,
    position: 0,
    chars: written ? chars : 0,
    beats: [
      {
        id: `b_${String(number)}`,
        order: 1,
        scene: 1,
        source_stage: '발단',
        summary: '요약',
        techniques: [],
        pov: '테오 1인칭',
        mode: '장면화',
        focus: '행동',
        density: '담백',
        tension: 3,
        target_chars: 800,
        version: written ? 1 : null,
        chars: written ? chars : null,
      },
    ],
  }
}

function job(key: string): Job {
  return {
    jobId: 'job_1',
    kind: 'chapter',
    key,
    workId: 'w_1',
    status: 'running',
    createdAt: '2026-11-08T00:00:00Z',
    startedAt: '2026-11-08T00:00:00Z',
    finishedAt: null,
    lastEventId: 0,
    error: null,
  }
}

type Call = { method: string; path: string; body: unknown }

function serve(
  chapters: Chapter[],
  answer: (
    body: Record<string, unknown>,
  ) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>,
  jobs: Job[] = [],
) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit = {}) => {
      const path = url.replace('http://127.0.0.1:9100/api/v1', '')
      const method = init.method ?? 'GET'
      const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : null
      calls.push({ method, path, body })
      const json = (data: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(data), { status }))
      if (path === '/works/w_1/chapters') return json({ chapters })
      if (path === '/works/w_1/jobs') return json({ jobs })
      if (method === 'POST' && path === '/works/w_1/export') {
        return Promise.resolve(answer(body as Record<string, unknown>)).then(
          (found) => new Response(JSON.stringify(found.body), { status: found.status }),
        )
      }
      return json({ code: 'NOT_FOUND', message: path, hint: null }, 404)
    }),
  )
  return calls
}

const copied = (numbers: number[]): ExportResult => ({
  chars: 30,
  chapters: numbers.map((n) => ({
    id: `ch_${String(n)}`,
    number: n,
    chars: 15,
    text: `${String(n)}화 본문\n\n둘째 문단`,
  })),
  files: [],
})

const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve())
const exportTarget = vi.fn<(request: ExportTargetRequest) => Promise<string | null>>(() =>
  Promise.resolve('D:\\글\\이름 없는 기사의 노래.txt'),
)
const onClose = vi.fn()

beforeEach(() => {
  localStorage.clear()
  writeText.mockClear()
  exportTarget.mockClear()
  onClose.mockClear()
  useServer.setState({ state: READY })
  window.aiplot = {
    server: {
      get: () => Promise.resolve(READY),
      retry: () => Promise.resolve(),
      onChange: () => () => undefined,
    },
    window: { minimize: () => Promise.resolve(), close: () => Promise.resolve() },
    dialog: { ...NO_DIALOGS, exportTarget },
    clipboard: { writeText },
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ExportDialog work={WORK} onClose={onClose} />
    </QueryClientProvider>,
  )
  return screen.getByRole('dialog', { name: text.title })
}

const box = (dialog: HTMLElement, name: string) =>
  within(dialog).getByRole<HTMLInputElement>('checkbox', { name: new RegExp(`^${name}`) })

test('finished chapters are picked; one being written or not finished cannot be', async () => {
  serve(
    [chapter(1, true, 5000), chapter(2, true, 5600), chapter(3, true), chapter(4, false)],
    () => ({ status: 500, body: {} }),
    [job('chapter:ch_3')],
  )
  const dialog = open()
  await within(dialog).findByText(text.chars('5,600'))
  expect(box(dialog, '1화').checked).toBe(true)
  expect(box(dialog, '2화').checked).toBe(true)
  await waitFor(() => {
    expect(box(dialog, '3화').disabled).toBe(true)
  })
  expect(within(dialog).getByText(text.writing)).toBeTruthy()
  expect(box(dialog, '4화').disabled).toBe(true)
  expect(within(dialog).getByText(text.unfinished)).toBeTruthy()
  expect(within(dialog).getByText(text.summary(2, '10,600'))).toBeTruthy()
  // 전체 선택 off, then one by one.
  fireEvent.click(box(dialog, text.selectAll))
  expect(within(dialog).getByText(text.summary(0, '0'))).toBeTruthy()
  expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: text.copy }).disabled).toBe(
    true,
  )
  fireEvent.click(box(dialog, '2화'))
  expect(within(dialog).getByText(text.summary(1, '5,600'))).toBeTruthy()
})

test('플랫폼 복사 copies a chapter at a time, then the next one', async () => {
  const calls = serve([chapter(1, true), chapter(2, true)], () => ({
    status: 200,
    body: copied([1, 2]),
  }))
  const dialog = open()
  await within(dialog).findByText(text.summary(2, '10,000'))
  fireEvent.click(within(dialog).getByRole('button', { name: text.copy }))
  expect(await within(dialog).findByText(text.copied(1, '15'))).toBeTruthy()
  expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
    chapters: ['ch_1', 'ch_2'],
    format: 'copy',
  })
  expect(writeText).toHaveBeenLastCalledWith('1화 본문\n\n둘째 문단')
  const next = within(dialog).getByRole('button', { name: text.copyNext(2) })
  await waitFor(() => {
    expect(document.activeElement).toBe(next)
  })
  fireEvent.click(next)
  expect(await within(dialog).findByText(text.copied(2, '15'))).toBeTruthy()
  expect(writeText).toHaveBeenLastCalledWith('2화 본문\n\n둘째 문단')
  expect(within(dialog).getByText(text.copiedAll)).toBeTruthy()
  expect(within(dialog).queryByRole('button', { name: /다음 화/ })).toBeNull()
})

test('a merged file goes where the user saves it; the format is remembered', async () => {
  const calls = serve([chapter(1, true), chapter(2, true)], (body) => ({
    status: 200,
    body: { chars: 10000, chapters: [], files: [body.path] },
  }))
  const dialog = open()
  await within(dialog).findByText(text.summary(2, '10,000'))
  fireEvent.click(within(dialog).getByRole('radio', { name: text.formats.txt }))
  expect(
    within(dialog).getByRole<HTMLInputElement>('radio', { name: text.layouts.merged }).checked,
  ).toBe(true)
  fireEvent.click(within(dialog).getByRole('button', { name: text.save }))
  expect(await within(dialog).findByText(text.saved(1, '10,000'))).toBeTruthy()
  expect(exportTarget).toHaveBeenCalledWith({
    format: 'txt',
    layout: 'merged',
    name: WORK.title,
  })
  expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
    chapters: ['ch_1', 'ch_2'],
    format: 'txt',
    layout: 'merged',
    path: 'D:\\글\\이름 없는 기사의 노래.txt',
  })
  expect(within(dialog).getByText('D:\\글\\이름 없는 기사의 노래.txt')).toBeTruthy()
  expect(localStorage.getItem('aiplot.export.format')).toBe('txt')
})

test('one file per chapter asks for a folder; one chapter is one file named after it', async () => {
  const calls = serve([chapter(1, true), chapter(2, true)], () => ({
    status: 200,
    body: { chars: 5000, chapters: [], files: ['D:\\글\\a.docx'] },
  }))
  localStorage.setItem('aiplot.export.format', 'docx')
  const dialog = open()
  await within(dialog).findByText(text.summary(2, '10,000'))
  fireEvent.click(within(dialog).getByRole('radio', { name: text.layouts.each }))
  exportTarget.mockResolvedValueOnce(null)
  fireEvent.click(within(dialog).getByRole('button', { name: text.save }))
  await waitFor(() => {
    expect(exportTarget).toHaveBeenCalledWith({ format: 'docx', layout: 'each', name: WORK.title })
  })
  // Cancelled: nothing exported, nothing remembered.
  expect(calls.some((c) => c.method === 'POST')).toBe(false)
  fireEvent.click(box(dialog, '1화'))
  expect(within(dialog).queryByRole('radio', { name: text.layouts.each })).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: text.save }))
  await within(dialog).findByText(text.saved(1, '5,000'))
  expect(exportTarget).toHaveBeenLastCalledWith({
    format: 'docx',
    layout: 'merged',
    name: `${WORK.title} 2화`,
  })
})

test('a file the OS refused says so and keeps the choices', async () => {
  serve([chapter(1, true)], () => ({
    status: 500,
    body: { code: 'EXPORT_WRITE_FAILED', message: 'in use', hint: null },
  }))
  localStorage.setItem('aiplot.export.format', 'txt')
  const dialog = open()
  await within(dialog).findByText(text.summary(1, '5,000'))
  fireEvent.click(within(dialog).getByRole('button', { name: text.save }))
  expect(await within(dialog).findByText(text.writeFailed)).toBeTruthy()
  expect(
    within(dialog).getByRole<HTMLInputElement>('radio', { name: text.formats.txt }).checked,
  ).toBe(true)
})

test('no chapter written yet: the dialog says so', async () => {
  serve([], () => ({ status: 500, body: {} }))
  const dialog = open()
  expect(await within(dialog).findByText(text.none)).toBeTruthy()
  expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: text.copy }).disabled).toBe(
    true,
  )
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(onClose).toHaveBeenCalled()
})

test('the dialog holds the focus, then gives it to the button once it can be pressed', async () => {
  serve([chapter(1, true)], () => ({ status: 200, body: copied([1]) }))
  const dialog = open()
  expect(document.activeElement).toBe(dialog)
  const button = within(dialog).getByRole('button', { name: text.copy })
  await waitFor(() => {
    expect(document.activeElement).toBe(button)
  })
})

test('nothing changes and nothing closes while an export runs', async () => {
  let finish: (value: { status: number; body: unknown }) => void = () => undefined
  const calls = serve(
    [chapter(1, true), chapter(2, true)],
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const dialog = open()
  await within(dialog).findByText(text.summary(2, '10,000'))
  fireEvent.click(within(dialog).getByRole('button', { name: text.copy }))
  await waitFor(() => {
    expect(box(dialog, '1화').matches(':disabled')).toBe(true)
  })
  expect(within(dialog).getByRole('radio', { name: text.formats.txt }).matches(':disabled')).toBe(
    true,
  )
  expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: text.copy }).disabled).toBe(
    true,
  )
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(onClose).not.toHaveBeenCalled()
  finish({ status: 200, body: copied([1, 2]) })
  expect(await within(dialog).findByText(text.copied(1, '15'))).toBeTruthy()
  expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
})

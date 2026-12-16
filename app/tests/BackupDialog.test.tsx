import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ServerState } from '../src/api/bridge'
import { BackupDialog, backupName, sizeText } from '../src/components/BackupDialog'
import { NewBookDialog } from '../src/components/NewBookDialog'
import { useServer } from '../src/stores/server'
import { strings } from '../src/strings'
import type { Work } from '../src/types'
import { NO_CLIPBOARD, NO_DIALOGS } from './serverFixtures'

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
  last_item: null,
  color: null,
  cover_id: null,
  updated_at: '2026-11-08T00:00:00.000Z',
}

const text = strings.backup

type Call = { method: string; path: string; body: unknown }

function serve(answer: (path: string) => { status: number; body: unknown }) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit = {}) => {
      const path = url.replace('http://127.0.0.1:9100/api/v1', '')
      const method = init.method ?? 'GET'
      const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : null
      calls.push({ method, path, body })
      const found = answer(path)
      return Promise.resolve(new Response(JSON.stringify(found.body), { status: found.status }))
    }),
  )
  return calls
}

const backupTarget = vi.fn<(name: string) => Promise<string | null>>(() =>
  Promise.resolve('D:\\백업\\책.aiplot'),
)
const pickBackup = vi.fn<() => Promise<string | null>>(() => Promise.resolve('D:\\백업\\책.aiplot'))
const onClose = vi.fn()

beforeEach(() => {
  backupTarget.mockClear()
  pickBackup.mockClear()
  onClose.mockClear()
  useServer.setState({ state: READY })
  window.aiplot = {
    server: {
      get: () => Promise.resolve(READY),
      retry: () => Promise.resolve(),
      onChange: () => () => undefined,
    },
    window: { minimize: () => Promise.resolve(), close: () => Promise.resolve() },
    dialog: { ...NO_DIALOGS, backupTarget, pickBackup },
    clipboard: NO_CLIPBOARD,
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

test('a backup is named after the title and the day; sizes read as people say them', () => {
  expect(backupName('기사의 노래', new Date(2026, 11, 6))).toBe('기사의 노래_2026-12-06')
  expect(sizeText(300)).toBe('1 KB')
  expect(sizeText(845 * 1024)).toBe('845 KB')
  expect(sizeText(12.34 * 1024 * 1024)).toBe('12.3 MB')
})

test('백업 생성 saves where the user says, then shows the path and size', async () => {
  const calls = serve(() => ({
    status: 200,
    body: { path: 'D:\\백업\\책.aiplot', bytes: 2 * 1024 * 1024 },
  }))
  wrap(<BackupDialog work={WORK} onClose={onClose} />)
  const dialog = screen.getByRole('dialog', { name: text.title })
  expect(within(dialog).getByText(text.what)).toBeTruthy()
  // Cancelled in the OS dialog: nothing is written.
  backupTarget.mockResolvedValueOnce(null)
  fireEvent.click(within(dialog).getByRole('button', { name: text.save }))
  await waitFor(() => {
    expect(backupTarget).toHaveBeenCalledTimes(1)
  })
  expect(calls).toEqual([])
  expect(backupTarget.mock.calls[0]?.[0]).toMatch(/^이름 없는 기사의 노래_\d{4}-\d{2}-\d{2}$/)
  fireEvent.click(within(dialog).getByRole('button', { name: text.save }))
  expect(await within(dialog).findByText(text.done)).toBeTruthy()
  expect(calls).toEqual([
    { method: 'POST', path: '/works/w_1/backup', body: { path: 'D:\\백업\\책.aiplot' } },
  ])
  expect(within(dialog).getByText('D:\\백업\\책.aiplot')).toBeTruthy()
  expect(within(dialog).getByText(text.size('2.0 MB'))).toBeTruthy()
  const close = within(dialog).getByRole('button', { name: text.close })
  await waitFor(() => {
    expect(document.activeElement).toBe(close)
  })
})

test('a file the OS refused says so', async () => {
  serve(() => ({
    status: 500,
    body: { code: 'BACKUP_WRITE_FAILED', message: 'in use', hint: null },
  }))
  wrap(<BackupDialog work={WORK} onClose={onClose} />)
  const dialog = screen.getByRole('dialog', { name: text.title })
  fireEvent.click(within(dialog).getByRole('button', { name: text.save }))
  expect(await within(dialog).findByText(text.writeFailed)).toBeTruthy()
})

test('a backup taken in from 새로 만들기 opens as the new book', async () => {
  const imported: Work = { ...WORK, id: 'w_2', title: `${WORK.title} (가져옴)` }
  const calls = serve(() => ({ status: 201, body: imported }))
  const onCreated = vi.fn()
  wrap(<NewBookDialog onClose={onClose} onCreated={onCreated} />)
  const dialog = screen.getByRole('dialog', { name: strings.newBook.title })
  fireEvent.click(within(dialog).getByRole('button', { name: text.importButton }))
  await waitFor(() => {
    expect(onCreated).toHaveBeenCalledWith(imported)
  })
  expect(calls[0]).toEqual({
    method: 'POST',
    path: '/backups/import',
    body: { path: 'D:\\백업\\책.aiplot' },
  })
})

test('a backup from a newer Aiplot, or not a backup, says why', async () => {
  let code = 'BACKUP_TOO_NEW'
  serve(() => ({ status: code === 'BACKUP_TOO_NEW' ? 409 : 422, body: { code, message: '' } }))
  const onCreated = vi.fn()
  wrap(<NewBookDialog onClose={onClose} onCreated={onCreated} />)
  const dialog = screen.getByRole('dialog', { name: strings.newBook.title })
  const button = within(dialog).getByRole('button', { name: text.importButton })
  fireEvent.click(button)
  expect(await within(dialog).findByText(text.importTooNew)).toBeTruthy()
  code = 'BACKUP_INVALID'
  fireEvent.click(button)
  expect(await within(dialog).findByText(text.importInvalid)).toBeTruthy()
  // Cancelled in the OS dialog: nothing happens.
  pickBackup.mockResolvedValueOnce(null)
  fireEvent.click(button)
  await waitFor(() => {
    expect(pickBackup).toHaveBeenCalledTimes(3)
  })
  expect(onCreated).not.toHaveBeenCalled()
})

test('typing a title while a backup is taken in never drops it', async () => {
  const imported: Work = { ...WORK, id: 'w_2', title: `${WORK.title} (가져옴)` }
  let answer: (value: Response) => void = () => undefined
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve
        }),
    ),
  )
  const onCreated = vi.fn()
  wrap(<NewBookDialog onClose={onClose} onCreated={onCreated} />)
  const dialog = screen.getByRole('dialog', { name: strings.newBook.title })
  fireEvent.click(within(dialog).getByRole('button', { name: text.importButton }))
  await waitFor(() => {
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: text.importButton }).disabled,
    ).toBe(true)
  })
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '새 제목' } })
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(onClose).not.toHaveBeenCalled()
  expect(
    within(dialog).getByRole<HTMLButtonElement>('button', { name: text.importButton }).disabled,
  ).toBe(true)
  answer(new Response(JSON.stringify(imported), { status: 201 }))
  await waitFor(() => {
    expect(onCreated).toHaveBeenCalledWith(imported)
  })
})

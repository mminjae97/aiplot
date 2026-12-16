import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AiplotBridge, ServerState } from '../src/api/bridge'
import { setupOpens, useSetupJob } from '../src/api/setup'
import { App } from '../src/App'
import { useNavigation } from '../src/stores/navigation'
import { connectServer, useServer } from '../src/stores/server'
import { strings } from '../src/strings'
import type { Draft, HealthResponse, SetupStatus, Work } from '../src/types'
import { NO_CLIPBOARD, NO_DIALOGS } from './serverFixtures'

const READY: ServerState = {
  status: 'ready',
  baseUrl: 'http://127.0.0.1:9100',
  token: 'tok',
  restarts: 0,
}
const GB = 1024 ** 3

const pickModel = vi.fn(() => Promise.resolve<string | null>('D:\\models\\base.gguf'))

function bridge(): AiplotBridge {
  return {
    server: {
      get: () => Promise.resolve(READY),
      retry: () => Promise.resolve(),
      onChange: () => () => undefined,
    },
    window: {
      minimize: () => Promise.resolve(),
      close: () => Promise.resolve(),
    },
    dialog: { ...NO_DIALOGS, pickModel },
    clipboard: NO_CLIPBOARD,
  }
}

function health(state: HealthResponse['llama']['state']): HealthResponse {
  return { status: 'ok', llama: { state, profile: 'q5', restarts: 0, message: null }, vram: null }
}

function setupStatus(jobId: string | null): SetupStatus {
  return {
    items: [
      {
        id: 'llama',
        status: 'missing',
        path: 'C:\\data\\llama\\b11982',
        custom: false,
        total_bytes: 0.6 * GB,
        present_bytes: 0,
      },
      {
        id: 'model',
        status: 'partial',
        path: 'C:\\data\\models\\base.gguf',
        custom: false,
        total_bytes: 5.4 * GB,
        present_bytes: 2.7 * GB,
      },
    ],
    remaining_bytes: 3.3 * GB,
    free_bytes: 100 * GB,
    job_id: jobId,
  }
}

type Call = { method: string; path: string; body: unknown }

const WORK: Work = {
  id: 'w_1',
  title: '책',
  stage: 1,
  locked_stage: 0,
  last_item: null,
  color: null,
  cover_id: null,
  updated_at: '2026-11-03T00:00:00.000Z',
}

const DRAFT: Draft = {
  id: 'dr_1',
  work_id: 'w_1',
  type: 'world',
  card_id: null,
  category: 'rule',
  part_id: null,
  notes: '',
  sentences: [],
  turns: [],
  pinned: [],
  generated: null,
}

/** The setup endpoints behind fetch; the job's SSE stream is pushed by the test. */
function serve() {
  const state = {
    health: health('missing_model'),
    jobId: null as string | null,
    // /health answers 500 this many more times (the server busy right after start).
    healthFailures: 0,
    // pause/resume/cancel answer with this error instead of the job.
    controlError: null as string | null,
  }
  const calls: Call[] = []
  let open = false
  let push: (text: string) => void = () => undefined
  let end: () => void = () => undefined
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit = {}) => {
      const path = url.replace('http://127.0.0.1:9100/api/v1', '')
      const method = init.method ?? 'GET'
      const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : null
      calls.push({ method, path, body })
      const json = (data: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(data), { status }))
      if (path === '/health') {
        if (state.healthFailures > 0) {
          state.healthFailures -= 1
          return json({ code: 'INTERNAL_ERROR', message: 'busy', hint: null }, 500)
        }
        return json(state.health)
      }
      if (path === '/setup') return json(setupStatus(state.jobId))
      if (path === '/works') return json({ works: [] })
      if (path === '/setup/download' || path === '/setup/paths') {
        state.jobId = 'job_1'
        return json({ jobId: 'job_1' }, 202)
      }
      if (path.startsWith('/jobs/job_1/events')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            open = true
            const encoder = new TextEncoder()
            push = (text) => {
              controller.enqueue(encoder.encode(text))
            }
            end = () => {
              controller.close()
            }
          },
        })
        return Promise.resolve(new Response(stream, { status: 200 }))
      }
      if (path.startsWith('/jobs/job_1/')) {
        if (state.controlError !== null) {
          return json({ code: state.controlError, message: path, hint: null }, 409)
        }
        return json({ jobId: 'job_1' })
      }
      // One open book (an empty world book) with a card drawer to open.
      if (path === '/works/w_1') return json(WORK)
      if (path.startsWith('/works/w_1/cards')) return json({ cards: [] })
      if (path.startsWith('/works/w_1/relations')) return json({ relations: [] })
      if (method === 'POST' && path === '/works/w_1/drafts') return json(DRAFT, 201)
      if (method === 'GET' && path === '/drafts/dr_1') return json(DRAFT)
      if (method === 'DELETE' && path === '/drafts/dr_1')
        return Promise.resolve(new Response(null, { status: 204 }))
      return json({ code: 'NOT_FOUND', message: path, hint: null }, 404)
    }),
  )
  const event = async (id: number, type: string, data: unknown) => {
    // Only once the app has opened the job's stream.
    await waitFor(() => {
      expect(open).toBe(true)
    })
    act(() => {
      push(`id: ${String(id)}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
    })
  }
  return {
    state,
    calls,
    event,
    finish: () => {
      act(() => {
        end()
      })
    },
  }
}

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  )
  return client
}

beforeEach(() => {
  useServer.setState({ state: null })
  useNavigation.setState({
    screen: { name: 'library' },
    highlight: null,
    setupPending: false,
    drawerOpen: false,
  })
  useSetupJob.setState({ jobId: null })
  window.aiplot = bridge()
  connectServer()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

test('a missing model opens the first-run screen, which can be put off', async () => {
  serve()
  renderApp()
  expect(await screen.findByRole('heading', { name: strings.setup.title })).toBeTruthy()
  for (const line of [...strings.setup.can, ...strings.setup.limits]) {
    expect(screen.getByText(line)).toBeTruthy()
  }
  expect(await screen.findByText(strings.setup.partial(50))).toBeTruthy()
  expect(screen.getByText(strings.setup.space('3.3GB', '100.0GB'))).toBeTruthy()
  // Part of the model is already there: the button says it continues.
  expect(screen.getByRole('button', { name: strings.setup.resume })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: strings.setup.later }))
  expect(await screen.findByText(strings.library.empty)).toBeTruthy()
})

test('a first /health that fails is asked again, so S0-1 still opens', async () => {
  const { state } = serve()
  state.healthFailures = 1
  renderApp()
  expect(
    await screen.findByRole('heading', { name: strings.setup.title }, { timeout: 4000 }),
  ).toBeTruthy()
})

test('a pause the server refuses says why', async () => {
  const { state, event } = serve()
  renderApp()
  fireEvent.click(await screen.findByRole('button', { name: strings.setup.resume }))
  await event(1, 'progress', { done: 3 * GB, total: 6 * GB, etaSec: 720, step: 'base.gguf' })
  state.controlError = 'JOB_FINISHED'
  fireEvent.click(await screen.findByRole('button', { name: strings.setup.pause }))
  expect(await screen.findByText(strings.setup.errors.JOB_FINISHED ?? '-')).toBeTruthy()
})

test('the fixture LLM needs no first run', async () => {
  const { state } = serve()
  state.health = health('fake')
  renderApp()
  expect(await screen.findByText(strings.library.empty)).toBeTruthy()
  expect(screen.queryByRole('heading', { name: strings.setup.title })).toBeNull()
})

test('a download shows progress, keeps going from the library, then loads the model', async () => {
  const { state, calls, event, finish } = serve()
  renderApp()
  fireEvent.click(await screen.findByRole('button', { name: strings.setup.resume }))
  await event(1, 'progress', { done: 3 * GB, total: 6 * GB, etaSec: 720, step: 'base.gguf' })
  expect(await screen.findByText(strings.setup.downloading(strings.setup.model))).toBeTruthy()
  expect(screen.getByText(strings.setup.eta('약 12분'))).toBeTruthy()
  expect(screen.getByText(/50% · 3.0GB \/ 6.0GB/)).toBeTruthy()
  expect(calls.find((c) => c.path === '/setup/download')?.method).toBe('POST')

  fireEvent.click(screen.getByRole('button', { name: strings.setup.pause }))
  await event(2, 'paused', { reason: 'user' })
  expect(await screen.findByText(strings.setup.paused)).toBeTruthy()
  expect(calls.some((c) => c.path === '/jobs/job_1/pause')).toBe(true)
  await event(3, 'resumed', {})

  // Waiting in the library: the top bar shows the download and leads back.
  fireEvent.click(screen.getByRole('button', { name: strings.setup.background }))
  const chip = await screen.findByRole('button', { name: strings.setup.chip(50) })
  await event(4, 'progress', {
    done: 4.5 * GB,
    total: 6 * GB,
    etaSec: 300,
    step: 'verify base.gguf',
  })
  expect(await screen.findByRole('button', { name: strings.setup.chip(75) })).toBeTruthy()
  fireEvent.click(chip)
  expect(await screen.findByText(strings.setup.verifying(strings.setup.model))).toBeTruthy()

  state.jobId = null
  state.health = health('starting')
  await event(5, 'done', { result: { installed: ['llama', 'model'] } })
  finish()
  expect(await screen.findByText(strings.setup.loading)).toBeTruthy()
  state.health = health('ready')
  expect(await screen.findByText(strings.setup.ready, {}, { timeout: 4000 })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: strings.setup.start }))
  expect(await screen.findByText(strings.library.empty)).toBeTruthy()
})

test('a failed download says why and can start again', async () => {
  const { state, event, finish } = serve()
  renderApp()
  fireEvent.click(await screen.findByRole('button', { name: strings.setup.resume }))
  state.jobId = null
  await event(1, 'error', { code: 'DOWNLOAD_FAILED', message: 'HTTP 503' })
  finish()
  expect(await screen.findByText(strings.setup.errors.DOWNLOAD_FAILED ?? '')).toBeTruthy()
  expect(screen.getByRole('button', { name: strings.setup.resume })).toBeTruthy()
})

test('files the user has are picked and checked by the server', async () => {
  const { calls } = serve()
  renderApp()
  fireEvent.click(await screen.findByRole('button', { name: strings.setup.usePaths }))
  const form = screen.getByRole('form', { name: strings.setup.pathsTitle })
  const [browseModel] = within(form).getAllByRole('button', { name: strings.setup.browse })
  if (!browseModel) throw new Error('no browse button')
  fireEvent.click(browseModel)
  await waitFor(() => {
    expect(within(form).getByLabelText<HTMLInputElement>(strings.setup.modelPath).value).toBe(
      'D:\\models\\base.gguf',
    )
  })
  fireEvent.click(within(form).getByRole('button', { name: strings.setup.check }))
  await waitFor(() => {
    expect(calls.find((c) => c.path === '/setup/paths')).toMatchObject({
      method: 'PUT',
      body: { model_path: 'D:\\models\\base.gguf', llama_dir: null },
    })
  })
})

test('when llama.cpp fails, other files can be picked; a failed check says why', async () => {
  const { state, event, finish } = serve()
  state.health = {
    ...health('error'),
    llama: { state: 'error', profile: 'q5', restarts: 3, message: 'exit code 1' },
  }
  renderApp()
  expect(await screen.findByText(new RegExp(strings.setup.llamaError))).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: strings.setup.usePaths }))
  const form = screen.getByRole('form', { name: strings.setup.pathsTitle })
  fireEvent.change(within(form).getByLabelText(strings.setup.modelPath), {
    target: { value: 'D:\\other.gguf' },
  })
  fireEvent.click(within(form).getByRole('button', { name: strings.setup.check }))
  state.jobId = null
  await event(1, 'error', { code: 'MODEL_MISMATCH', message: 'sha256 differs' })
  finish()
  expect(await screen.findByText(strings.setup.errors.MODEL_MISMATCH ?? '')).toBeTruthy()
  // Seen here, so the library's top bar does not keep reporting it.
  fireEvent.click(screen.getByRole('button', { name: strings.setup.later }))
  expect(await screen.findByText(strings.library.empty)).toBeTruthy()
  expect(screen.queryByRole('button', { name: strings.setup.chipFailed })).toBeNull()
})

test('a stopped llama-server between processes reads as loading', async () => {
  const { state } = serve()
  state.health = health('missing_model')
  renderApp()
  await screen.findByRole('heading', { name: strings.setup.title })
  state.health = health('stopped')
  fireEvent.click(screen.getByRole('button', { name: strings.setup.later }))
  // Back on S0-1 (as from the chip) with fresh health.
  act(() => {
    useNavigation.getState().open({ name: 'setup' })
  })
  await waitFor(
    () => {
      expect(screen.getByText(strings.setup.loading)).toBeTruthy()
    },
    { timeout: 4000 },
  )
})

test('S0-1 opens on entering a setup state, never while one lasts or with the fixture LLM', () => {
  expect(setupOpens(null, health('missing_model'))).toBe(true)
  expect(setupOpens(null, health('error'))).toBe(true)
  expect(setupOpens(health('starting'), health('error'))).toBe(true)
  expect(setupOpens(health('ready'), health('error'))).toBe(true)
  expect(setupOpens(health('stopped'), health('missing_binary'))).toBe(true)
  // The same failure, polled again or after "나중에 하기".
  expect(setupOpens(health('error'), health('error'))).toBe(false)
  expect(setupOpens(health('missing_model'), health('error'))).toBe(false)
  for (const state of ['fake', 'starting', 'stopped', 'ready'] as const) {
    expect(setupOpens(null, health(state))).toBe(false)
    expect(setupOpens(health('error'), health(state))).toBe(false)
  }
})

test('llama-server failing after the first check opens S0-1, once per failure', async () => {
  const { state } = serve()
  // Files present: right after boot the model is still loading.
  state.health = health('starting')
  const client = renderApp()
  expect(await screen.findByText(strings.library.empty)).toBeTruthy()
  // Three restarts later it gave up (OOM, driver), seen by the next poll.
  state.health = health('error')
  expect(
    await screen.findByText(new RegExp(strings.setup.llamaError), {}, { timeout: 4000 }),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: strings.setup.later }))
  expect(await screen.findByText(strings.library.empty)).toBeTruthy()
  // The same failure does not send the user back.
  await poll(client)
  await poll(client)
  expect(screen.queryByRole('heading', { name: strings.setup.title })).toBeNull()
  // It ran again and failed anew: S0-1 opens again.
  state.health = health('ready')
  await poll(client)
  expect(screen.queryByRole('heading', { name: strings.setup.title })).toBeNull()
  state.health = health('error')
  await poll(client)
  expect(await screen.findByText(new RegExp(strings.setup.llamaError))).toBeTruthy()
})

/** A /health poll, rendered before the next: TanStack Query tells observers on a timer. */
async function poll(client: QueryClient) {
  await act(async () => {
    await client.refetchQueries({ queryKey: ['health'] })
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

/** The app open at the world book, llama running. */
async function renderBook() {
  const served = serve()
  served.state.health = health('ready')
  useNavigation.setState({ screen: { name: 'world', workId: 'w_1' } })
  const client = renderApp()
  await screen.findByRole('button', { name: strings.worldBook.newEntry })
  return { ...served, client }
}

const chipName = strings.setup.chipLlamaFailed
const setupHeading = () => screen.queryByRole('heading', { name: strings.setup.title })

test('inside a book a failure only shows the chip; S0-1 opens on the way to the library', async () => {
  const { state, client } = await renderBook()
  state.health = health('error')
  await poll(client)
  expect(await screen.findByRole('button', { name: chipName })).toBeTruthy()
  // The book stays open.
  expect(useNavigation.getState().screen).toEqual({ name: 'world', workId: 'w_1' })
  expect(setupHeading()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: strings.contents.back }))
  expect(await screen.findByText(new RegExp(strings.setup.llamaError))).toBeTruthy()
  // Once per failure: "나중에 하기" holds while it lasts, and no chip is left behind.
  fireEvent.click(screen.getByRole('button', { name: strings.setup.later }))
  expect(await screen.findByText(strings.library.empty)).toBeTruthy()
  await poll(client)
  expect(setupHeading()).toBeNull()
  expect(screen.queryByRole('button', { name: chipName })).toBeNull()
})

test('the chip opens S0-1 at once when no drawer is open', async () => {
  const { state, client } = await renderBook()
  state.health = health('error')
  await poll(client)
  fireEvent.click(await screen.findByRole('button', { name: chipName }))
  expect(await screen.findByText(new RegExp(strings.setup.llamaError))).toBeTruthy()
  // S0-1 has shown it: the library no longer waits for it.
  fireEvent.click(screen.getByRole('button', { name: strings.setup.later }))
  expect(await screen.findByText(strings.library.empty)).toBeTruthy()
})

test('a failure under an open card drawer keeps its draft; the chip only explains', async () => {
  const { state, client, calls } = await renderBook()
  fireEvent.click(screen.getByRole('button', { name: strings.worldBook.newEntry }))
  await waitFor(() => {
    expect(useNavigation.getState().drawerOpen).toBe(true)
  })
  await waitFor(() => {
    expect(calls.some((c) => c.method === 'POST' && c.path === '/works/w_1/drafts')).toBe(true)
  })
  state.health = health('error')
  await poll(client)
  const chip = await screen.findByRole('button', { name: chipName })
  expect(chip.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(chip)
  expect(await screen.findByText(strings.setup.chipAfterDrawer)).toBeTruthy()
  await poll(client)
  expect(setupHeading()).toBeNull()
  expect(useNavigation.getState().screen).toEqual({ name: 'world', workId: 'w_1' })
  expect(calls.some((c) => c.method === 'DELETE' && c.path === '/drafts/dr_1')).toBe(false)
  // Closed (nothing unsaved): the chip leads to S0-1 now.
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: strings.drawer.close }),
  )
  await waitFor(() => {
    expect(useNavigation.getState().drawerOpen).toBe(false)
  })
  expect(screen.queryByText(strings.setup.chipAfterDrawer)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: chipName }))
  expect(await screen.findByText(new RegExp(strings.setup.llamaError))).toBeTruthy()
})

test('the download chip under an open card drawer also only explains', async () => {
  const { state, calls, event } = await renderBook()
  fireEvent.click(screen.getByRole('button', { name: strings.worldBook.newEntry }))
  await waitFor(() => {
    expect(useNavigation.getState().drawerOpen).toBe(true)
  })
  state.jobId = 'job_1'
  act(() => {
    useSetupJob.getState().follow('job_1')
  })
  await event(1, 'progress', { done: 3 * GB, total: 6 * GB, etaSec: 720, step: 'base.gguf' })
  const chip = await screen.findByRole('button', { name: strings.setup.chip(50) })
  expect(chip.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(chip)
  expect(await screen.findByText(strings.setup.chipAfterDrawer)).toBeTruthy()
  expect(setupHeading()).toBeNull()
  expect(useNavigation.getState().screen).toEqual({ name: 'world', workId: 'w_1' })
  expect(calls.some((c) => c.method === 'DELETE' && c.path === '/drafts/dr_1')).toBe(false)
})

test('the fixture LLM never shows the chip or opens S0-1 from a book', async () => {
  const { state, client } = await renderBook()
  state.health = health('fake')
  await poll(client)
  await poll(client)
  expect(screen.queryByRole('button', { name: chipName })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: strings.contents.back }))
  expect(await screen.findByText(strings.library.empty)).toBeTruthy()
  expect(setupHeading()).toBeNull()
})

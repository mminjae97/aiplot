// @vitest-environment node
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { exportDialog, parseExportTarget, safeFileName } from '../../electron/exportTarget'

const TITLES = { file: '원고 저장하기', folder: '폴더 고르기' }

test('only a well-formed request from the renderer is taken', () => {
  expect(parseExportTarget({ format: 'txt', layout: 'each', name: '책' })).toEqual({
    format: 'txt',
    layout: 'each',
    name: '책',
  })
  for (const bad of [
    null,
    'txt',
    { format: 'exe', layout: 'each', name: '책' },
    { format: 'txt', layout: 'all', name: '책' },
    { format: 'txt', layout: 'each', name: 3 },
  ]) {
    expect(parseExportTarget(bad)).toBeNull()
  }
})

test('suggested names are names Windows takes, as the server makes them', () => {
  expect(safeFileName('이름 없는 기사의 노래')).toBe('이름 없는 기사의 노래')
  expect(safeFileName('검: "피"의/노래?')).toBe('검 피 의 노래')
  expect(safeFileName('끝은...  ')).toBe('끝은')
  expect(safeFileName('CON')).toBe('_CON')
  expect(safeFileName('...')).toBe('_')
})

test('a merged file is saved by name; files per chapter go in a folder', () => {
  const saved = exportDialog(
    { format: 'docx', layout: 'merged', name: '책: 1부' },
    'D:\\글',
    TITLES,
  )
  expect(saved).toEqual({
    kind: 'save',
    options: {
      title: TITLES.file,
      defaultPath: join('D:\\글', '책 1부.docx'),
      filters: [{ name: 'DOCX', extensions: ['docx'] }],
      properties: ['showOverwriteConfirmation'],
    },
  })
  const folder = exportDialog({ format: 'txt', layout: 'each', name: '책' }, 'D:\\글', TITLES)
  expect(folder).toEqual({
    kind: 'folder',
    options: {
      title: TITLES.folder,
      defaultPath: 'D:\\글',
      properties: ['openDirectory', 'createDirectory'],
    },
  })
})

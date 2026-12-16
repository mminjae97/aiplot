// 원고 내보내기 (§11) in plain functions: which chapters may be picked, what is picked by
// default, the remembered format, and the file name the OS dialog suggests.
import type { Chapter, ExportFormat, ExportLayout, Job } from '../types'
import { isJobActive } from './directionEpisodes'
import { jobsOf } from './writingModel'
import { isFinished } from './readingModel'

export type ExportRow = { chapter: Chapter; state: 'ready' | 'writing' | 'unfinished' }

/** A chapter can be exported once written to its end and while no job writes into it. */
export function exportRows(chapters: readonly Chapter[], jobs: readonly Job[]): ExportRow[] {
  return [...chapters]
    .sort((a, b) => a.number - b.number)
    .map((chapter) => {
      if (jobsOf(chapter, jobs).some(isJobActive)) return { chapter, state: 'writing' }
      return { chapter, state: isFinished(chapter) ? 'ready' : 'unfinished' }
    })
}

/** The picked chapters still exportable, in order (a job may have started on one since). */
export function picked(rows: readonly ExportRow[], ids: ReadonlySet<string>): Chapter[] {
  return rows
    .filter((row) => row.state === 'ready' && ids.has(row.chapter.id))
    .map((r) => r.chapter)
}

export const charsOf = (chapters: readonly Chapter[]) =>
  chapters.reduce((sum, chapter) => sum + chapter.chars, 0)

/** The file the save dialog suggests: the title, with the chapter for a single one. */
export function suggestedName(title: string, chapters: readonly Chapter[]): string {
  const [only] = chapters
  return chapters.length === 1 && only ? `${title} ${String(only.number)}화` : title
}

/** One chapter is always one file, titled. */
export function layoutFor(chapters: readonly Chapter[], layout: ExportLayout): ExportLayout {
  return chapters.length > 1 ? layout : 'merged'
}

const FORMAT_KEY = 'aiplot.export.format'
const FORMATS: readonly ExportFormat[] = ['copy', 'txt', 'docx']

/** The last format used (§11: remembered), else 플랫폼 복사. */
export function savedFormat(): ExportFormat {
  try {
    const found = localStorage.getItem(FORMAT_KEY)
    return FORMATS.find((format) => format === found) ?? 'copy'
  } catch {
    return 'copy'
  }
}

export function saveFormat(format: ExportFormat) {
  try {
    localStorage.setItem(FORMAT_KEY, format)
  } catch {
    // Not remembered this time; nothing else depends on it.
  }
}

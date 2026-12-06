import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCurriculum } from '../../../site/src/curriculum/graph.ts'
import { parseBank, parseBranches, parseLesson } from '../../../site/src/curriculum/parse.ts'
import type { QuizBank } from './quiz.ts'

// Both the production and test compiler outputs preserve the same directory nesting.
const lessonsPath = fileURLToPath(new URL('../../../../../lessons/', import.meta.url))

export function loadQuizBanks(directory = lessonsPath): ReadonlyMap<string, QuizBank> {
  const spec = parseBranches(readFileSync(join(directory, 'branches.yaml'), 'utf8'))
  const lessons = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(directory, entry.name, 'README.md')))
    .map(({ name }) => {
      if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Invalid canonical lesson ID: ${name}`)
      return parseLesson(name, readFileSync(join(directory, name, 'README.md'), 'utf8'))
    })
  if (lessons.length === 0) throw new Error('Canonical curriculum has no lessons')
  buildCurriculum(spec, lessons)
  return new Map(
    lessons.map(({ id }) => {
      const file = join(directory, id, 'quiz.yaml')
      const topics = parseBank(readFileSync(file, 'utf8'))
      const version = createHash('sha256').update(JSON.stringify(topics)).digest('hex')
      return [id, { version, topics }]
    }),
  )
}

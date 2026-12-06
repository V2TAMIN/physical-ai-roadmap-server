import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createApp } from '../src/app.ts'
import { ApiError } from '../src/middleware/errors.ts'
import { loadQuizBanks } from '../src/models/content.ts'
import type { Attempt, LessonProgress, ProgressRow, Question, QuizRepository, SessionRow } from '../src/models/quiz.ts'
import { createQuizService } from '../src/services/quiz.ts'

const learnerA = '00000000-0000-0000-0000-000000000001'
const learnerB = '00000000-0000-0000-0000-000000000002'
const lesson = 'vectors-matrices'
const lessonPath = `/api/lessons/${lesson}`
const testOrigin = 'http://localhost:5173'
const migration = new URL('../../../../supabase/migrations/20261206000000_roadmap_quiz.sql', import.meta.url)

interface AttemptRow { id: string; date: string; answers: Attempt['answers'] }

// Runs the production SQL in an embedded PostgreSQL engine. Supabase Auth and its HTTP Data API are external to this harness.
async function setup(t: TestContext) {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
                 create schema auth; create table auth.users (id uuid primary key);`)
  await db.exec(await readFile(migration, 'utf8'))
  await db.query('insert into auth.users (id) values ($1), ($2)', [learnerA, learnerB])

  const attemptsSQL = 'select id, created_at::text as date, answers from public.quiz_attempts where user_id = $1 and lesson_id = $2'
  const repository: QuizRepository = {
    async getProgress(userId, lessonId) {
      const q = 'select *, completed_at::text as completed_at from public.user_progress where user_id = $1'
      return (await db.query<ProgressRow>(lessonId ? `${q} and lesson_id = $2` : q, lessonId ? [userId, lessonId] : [userId])).rows
    },
    async getAttempts(userId, lessonId) {
      return (await db.query<AttemptRow>(`${attemptsSQL} order by attempt_no`, [userId, lessonId])).rows
    },
    async getAttempt(userId, lessonId, sessionId) {
      return (await db.query<AttemptRow>(`${attemptsSQL} and id = $3`, [userId, lessonId, sessionId])).rows[0] ?? null
    },
    async getSession(userId, lessonId, sessionId) {
      const { rows } = await db.query<SessionRow>(`select id, quiz_version, picks, expires_at::text as expires_at from public.quiz_sessions
        where user_id = $1 and lesson_id = $2 and id = $3`, [userId, lessonId, sessionId])
      return rows[0] ?? null
    },
    async issueSession({ userId, lessonId, version, attemptCount, picks }) {
      return (await db.query<{ session: SessionRow | null }>('select public.issue_quiz_session($1,$2,$3,$4,$5) as session',
        [userId, lessonId, version, attemptCount, JSON.stringify(picks)])).rows[0].session
    },
    async submitAttempt({ userId, lessonId, sessionId, version, topics, answers }) {
      try {
        const { rows } = await db.query<{ attempt: { id: string; created_at: string; answers: Attempt['answers'] } }>(
          'select public.submit_quiz_attempt($1,$2,$3,$4,$5,$6) as attempt',
          [userId, lessonId, sessionId, version, topics, JSON.stringify(answers)])
        const { id, created_at, answers: graded } = rows[0].attempt
        return { id, date: created_at, answers: graded }
      } catch (error) {
        const code = (error as { code?: string }).code
        if (code === 'P4101') throw new ApiError(409, 'already_submitted', 'Already submitted')
        throw error
      }
    },
  }
  const banks = new Map(loadQuizBanks())
  return { db, repository, banks }
}

async function start(t: TestContext, context: Awaited<ReturnType<typeof setup>>) {
  const app = createApp({
    quiz: createQuizService(context.repository, context.banks),
    origins: [testOrigin],
    verifyUser: async (token) => token === 'learner-a' ? learnerA : token === 'learner-b' ? learnerB : null,
  })
  const http = app.listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => http.close())
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  return (path: string, token?: string, body?: unknown, origin = testOrigin) => fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Origin: origin,
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

test('HTTP quiz flow against embedded PostgreSQL using stubbed Auth', async (t) => {
  const context = await setup(t)
  const { db, banks } = context
  const call = await start(t, context)
  const bank = banks.get(lesson)!

  const health = await call('/api/health')
  assert.deepEqual(await health.json(), { status: 'ok' })
  assert.equal(health.headers.get('access-control-allow-origin'), testOrigin)
  assert.equal((await call('/api/health', undefined, undefined, 'https://denied.example')).status, 403)
  assert.equal((await call('/api/me/progress')).status, 401)
  assert.equal((await call('/api/me/progress', 'invalid')).status, 401)
  assert.equal((await call('/api/lessons/nonexistent/attempts', 'learner-a')).status, 404)
  const empty = await call('/api/me/progress', 'learner-a')
  assert.deepEqual(await empty.json(), { progress: {} })
  assert.equal(empty.headers.get('cache-control'), 'no-store')

  const issue = async (request = call) => {
    const response = await request(`${lessonPath}/quiz-sessions`, 'learner-a', {})
    assert.equal(response.status, 200)
    return await response.json() as { sessionId: string; questions: Question[] }
  }
  const correct = (question: Question) => bank.topics.find((topic) => topic.topic === question.topic)!.variants[question.variant].answer
  const first = await issue()
  assert.equal(first.questions.length, bank.topics.length)
  assert.deepEqual(Object.keys(first.questions[0]).sort(), ['choices', 'question', 'title', 'topic', 'variant'])
  assert.equal((await issue()).sessionId, first.sessionId)
  const wrongFirst = first.questions.map((q, i) => i === 0 ? (correct(q) + 1) % q.choices.length : correct(q))

  const submit = (sessionId: string, choices: unknown[], request = call) => request(`${lessonPath}/attempts`, 'learner-a', { sessionId, choices })
  const forged = await call(`${lessonPath}/attempts`, 'learner-a', { sessionId: first.sessionId, choices: wrongFirst, userId: learnerB })
  assert.equal(forged.status, 400)
  assert.equal((await submit(first.sessionId, wrongFirst.slice(1))).status, 400)
  assert.equal((await submit(first.sessionId, [999, ...wrongFirst.slice(1)])).status, 400)
  assert.equal((await submit(first.sessionId, [-1, ...wrongFirst.slice(1)])).status, 400)
  const stolen = await call(`${lessonPath}/attempts`, 'learner-b', { sessionId: first.sessionId, choices: wrongFirst })
  assert.equal(stolen.status, 404)

  const sameRequestTwice = await Promise.all([submit(first.sessionId, wrongFirst), submit(first.sessionId, wrongFirst)])
  for (const response of sameRequestTwice) {
    assert.equal(response.status, 200)
    const saved = await response.json() as { attempt: Attempt; progress: LessonProgress }
    assert.equal(saved.attempt.id, first.sessionId)
    assert.equal(saved.attempt.answers[0].correct, false)
    assert.equal(saved.attempt.answers[0].correctChoice, correct(first.questions[0]))
    assert.ok(saved.attempt.answers[0].section && saved.attempt.answers[0].explanation)
    assert.deepEqual(saved.progress, { status: 'in_progress', attemptCount: 1, completedAt: null, remainingCount: 1 })
  }
  assert.equal((await submit(first.sessionId, first.questions.map(correct))).status, 409)
  assert.deepEqual(await (await call(`${lessonPath}/attempts`, 'learner-b')).json(), { attempts: [], progress: null })

  const nextApp = await start(t, context)
  const retry = await issue(nextApp)
  assert.notEqual(retry.sessionId, first.sessionId)
  assert.deepEqual(retry.questions.map((q) => [q.topic, q.variant]), [[first.questions[0].topic, 1]])
  const completed = await submit(retry.sessionId, retry.questions.map(correct), nextApp)
  assert.equal(completed.status, 200)
  const { progress } = await completed.json() as { progress: LessonProgress }
  assert.equal(progress.status, 'done')
  assert.equal(progress.attemptCount, 2)
  assert.equal(progress.remainingCount, 0)
  assert.ok(progress.completedAt)
  assert.equal((await submit(first.sessionId, wrongFirst, nextApp)).status, 200)

  const retake = await issue(nextApp)
  assert.equal(retake.questions.length, bank.topics.length)
  const retaken = await submit(retake.sessionId, retake.questions.map((q) => (correct(q) + 1) % q.choices.length), nextApp)
  assert.equal(retaken.status, 200)
  const review = await (await nextApp(`${lessonPath}/attempts`, 'learner-a')).json() as { attempts: Attempt[]; progress: LessonProgress }
  assert.deepEqual(review.attempts.map(({ id }) => id), [first.sessionId, retry.sessionId, retake.sessionId])
  assert.equal(review.progress.completedAt, progress.completedAt)
  assert.equal(review.progress.status, 'done')
  assert.equal(review.progress.remainingCount, 0)

  const priorVersion = await issue(nextApp)
  banks.set(lesson, { ...bank, version: 'a'.repeat(64) })
  assert.equal((await submit(priorVersion.sessionId, priorVersion.questions.map(correct), nextApp)).status, 409)
  const expired = await issue(nextApp)
  await db.query("update public.quiz_sessions set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where id = $1", [expired.sessionId])
  assert.equal((await submit(expired.sessionId, expired.questions.map(correct), nextApp)).status, 409)
  assert.equal((await context.repository.getAttempts(learnerA, lesson)).length, 3)
})

test('SQL migration enforces grants and rolls back failed writes', async (t) => {
  const { db, banks } = await setup(t)
  const { version, topics } = banks.get(lesson)!
  const picks = topics.map(({ topic }) => ({ topic, variant: 0 }))
  const answers = topics.map((topic) => ({
    topic: topic.topic, variant: 0, choices: topic.variants[0].choices,
    correct: true, choice: topic.variants[0].answer, correctChoice: topic.variants[0].answer,
  }))
  const issueSQL = 'select public.issue_quiz_session($1,$2,$3,$4,$5) as session'
  const submitSQL = 'select public.submit_quiz_attempt($1,$2,$3,$4,$5,$6) as attempt'
  const issueData = [learnerA, lesson, version, 0, JSON.stringify(picks)]
  const hasCode = (code: string) => (error: unknown) => (error as { code?: string }).code === code

  const { rows } = await db.query<{ relrowsecurity: boolean }>(`select relrowsecurity from pg_class
    where relname in ('quiz_attempts','quiz_sessions','user_progress')`)
  assert.deepEqual(rows, Array.from({ length: 3 }, () => ({ relrowsecurity: true })))
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(db.query('select * from public.quiz_attempts'), hasCode('42501'))
    await assert.rejects(db.query(issueSQL, issueData), hasCode('42501'))
    await assert.rejects(db.query(submitSQL, [learnerA, lesson, learnerB, version, picks.map((p) => p.topic), '[]']), hasCode('42501'))
    await db.exec('reset role')
  }
  await db.exec('set role service_role')
  const { rows: [{ session }] } = await db.query<{ session: SessionRow }>(issueSQL, issueData)
  await assert.rejects(db.query('delete from public.quiz_attempts'), hasCode('42501'))
  const submitData = [learnerA, lesson, session.id, version, picks.map((p) => p.topic)]
  await assert.rejects(db.query(submitSQL, [...submitData, JSON.stringify(answers.slice(1))]), hasCode('P4103'))
  await assert.rejects(db.query(submitSQL, [...submitData, JSON.stringify(answers.slice().reverse())]), hasCode('P4103'))
  await db.exec('reset role')

  await db.exec(`alter table public.user_progress add constraint reject_test_insert check (lesson_id <> '${lesson}')`)
  await db.exec('set role service_role')
  await assert.rejects(db.query(submitSQL, [...submitData, JSON.stringify(answers)]), hasCode('23514'))
  assert.equal((await db.query('select * from public.quiz_attempts')).rows.length, 0)
  assert.equal((await db.query('select * from public.user_progress')).rows.length, 0)
  await db.exec('reset role')
  await db.exec('alter table public.user_progress drop constraint reject_test_insert')

  await db.exec('set role service_role')
  await db.query(submitSQL, [...submitData, JSON.stringify(answers)])
  await db.query(submitSQL, [...submitData, JSON.stringify(answers)])
  assert.equal((await db.query('select * from public.quiz_attempts')).rows.length, 1)
  assert.equal((await db.query<{ attempt_count: number }>('select attempt_count from public.user_progress')).rows[0].attempt_count, 1)
})

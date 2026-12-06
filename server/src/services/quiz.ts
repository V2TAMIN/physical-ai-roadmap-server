import { grade, pickVariants, sectionOf } from '../../../site/src/curriculum/quiz.ts'
import { ApiError } from '../middleware/errors.ts'
import type { Attempt, LessonProgress, ProgressRow, Question, QuizBank, QuizRepository, SessionRow } from '../models/quiz.ts'

export function expiredSession() {
  return new ApiError(409, 'stale_session', '퀴즈가 만료되었거나 변경되었습니다. 새 퀴즈를 시작해 주세요.')
}

function presentProgress(row: ProgressRow, bank: QuizBank): LessonProgress {
  return {
    status: row.completed_at ? 'done' : 'in_progress',
    completedAt: row.completed_at,
    attemptCount: row.attempt_count,
    remainingCount: row.completed_at ? 0 : row.quiz_version === bank.version ? row.remaining_count : bank.topics.length,
  }
}

function questionFor(bank: QuizBank, topicId: string, variant: number): Question {
  const topic = bank.topics.find(({ topic }) => topic === topicId)!
  const { question, choices } = topic.variants[variant]
  return { topic: topicId, variant, title: topic.title, question, choices }
}

export function createQuizService(repository: QuizRepository, banks: ReadonlyMap<string, QuizBank>) {
  function bankFor(lessonId: string): QuizBank {
    const bank = banks.get(lessonId)
    if (!bank) throw new ApiError(404, 'lesson_not_found', '강의를 찾을 수 없습니다.')
    return bank
  }

  async function priorResult(userId: string, lessonId: string, sessionId: string, choices: number[]) {
    const attempt = await repository.getAttempt(userId, lessonId, sessionId)
    if (attempt && (attempt.answers.length !== choices.length || attempt.answers.some((answer, i) => answer.choice !== choices[i]))) {
      throw new ApiError(409, 'already_submitted', '이미 다른 답안으로 제출된 퀴즈입니다.')
    }
    return attempt
  }

  async function submissionResult(userId: string, lessonId: string, bank: QuizBank, attempt: Attempt) {
    const [row] = await repository.getProgress(userId, lessonId)
    if (!row) throw new Error('Saved attempt has no progress row')
    return { attempt, progress: presentProgress(row, bank) }
  }

  return {
    async progress(userId: string) {
      const rows = await repository.getProgress(userId)
      return Object.fromEntries(rows.flatMap((row) => {
        const bank = banks.get(row.lesson_id)
        return bank ? [[row.lesson_id, presentProgress(row, bank)]] : []
      }))
    },
    async attempts(userId: string, lessonId: string) {
      const bank = bankFor(lessonId)
      const [[row], attempts] = await Promise.all([
        repository.getProgress(userId, lessonId), repository.getAttempts(userId, lessonId),
      ])
      return { attempts, progress: row ? presentProgress(row, bank) : null }
    },
    async issue(userId: string, lessonId: string) {
      const bank = bankFor(lessonId)
      let session: SessionRow | null = null
      // A concurrent attempt can change the retry set between the state read and the issuance lock.
      for (let retry = 0; retry < 2 && !session; retry++) {
        const [row] = await repository.getProgress(userId, lessonId)
        const latest = row?.quiz_version === bank.version ? Object.values(row.latest_answers) : []
        // A cleared lesson permits retakes of every topic while still cycling the latest variants.
        const history = row?.completed_at ? latest.map((answer) => ({ ...answer, correct: true })) : latest
        const picks = pickVariants(bank.topics, [{ date: row?.completed_at ?? '', answers: history }])
        session = await repository.issueSession({ userId, lessonId, version: bank.version, attemptCount: row?.attempt_count ?? 0, picks })
      }
      if (!session) throw expiredSession()
      return {
        sessionId: session.id,
        questions: session.picks.map(({ topic, variant }) => questionFor(bank, topic, variant)),
      }
    },
    async submit(userId: string, lessonId: string, sessionId: string, choices: number[]) {
      const bank = bankFor(lessonId)
      const prior = await priorResult(userId, lessonId, sessionId, choices)
      if (prior) return submissionResult(userId, lessonId, bank, prior)

      const session = await repository.getSession(userId, lessonId, sessionId)
      if (!session) {
        // A commit followed by opening a new quiz may have replaced the old session row.
        const committed = await priorResult(userId, lessonId, sessionId, choices)
        if (committed) return submissionResult(userId, lessonId, bank, committed)
        throw new ApiError(404, 'session_not_found', '퀴즈를 찾을 수 없습니다. 새 퀴즈를 시작해 주세요.')
      }
      if (session.quiz_version !== bank.version || Date.parse(session.expires_at) <= Date.now()) throw expiredSession()

      if (choices.length !== session.picks.length || session.picks.some(({ topic, variant }, i) => choices[i] >= questionFor(bank, topic, variant).choices.length)) {
        throw new ApiError(400, 'invalid_choices', '모든 문항에서 유효한 보기를 하나씩 선택해 주세요.')
      }
      const graded = grade(bank.topics, session.picks, choices)
      const answers = graded.map((answer) => {
        const topic = bank.topics.find(({ topic }) => topic === answer.topic)!
        const variant = topic.variants[answer.variant]
        return {
          ...answer,
          ...questionFor(bank, answer.topic, answer.variant),
          explanation: variant.explanation,
          section: sectionOf(topic, answer.variant),
          correctChoice: variant.answer,
        }
      })
      const attempt = await repository.submitAttempt({
        userId, lessonId, sessionId, version: bank.version, topics: bank.topics.map(({ topic }) => topic), answers,
      })
      return submissionResult(userId, lessonId, bank, attempt)
    },
  }
}

export type QuizService = ReturnType<typeof createQuizService>

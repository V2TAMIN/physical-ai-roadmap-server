import type { RequestHandler } from 'express'
import type { UserLocals } from '../middleware/auth.ts'
import { ApiError } from '../middleware/errors.ts'
import type { QuizService } from '../services/quiz.ts'

type LessonHandler = RequestHandler<{ id: string }, unknown, unknown, unknown, UserLocals>
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

export function quizControllers(service: QuizService) {
  const progress: RequestHandler = async (_req, res) => {
    res.json({ progress: await service.progress(res.locals.userId) })
  }
  const attempts: LessonHandler = async (req, res) => {
    res.json(await service.attempts(res.locals.userId, req.params.id))
  }
  const issue: LessonHandler = async (req, res) => {
    res.json(await service.issue(res.locals.userId, req.params.id))
  }
  const submit: LessonHandler = async (req, res) => {
    const body = req.body as Record<string, unknown> | null | undefined
    const { sessionId, choices } = body ?? {}
    if (typeof sessionId !== 'string' || !UUID.test(sessionId) || !Array.isArray(choices) ||
        !choices.length || choices.length > 256 || choices.some((choice) => !Number.isSafeInteger(choice) || choice < 0) ||
        Object.keys(body ?? {}).some((key) => key !== 'sessionId' && key !== 'choices')) {
      throw new ApiError(400, 'invalid_submission', '퀴즈와 답안 형식을 확인해 주세요.')
    }
    res.json(await service.submit(res.locals.userId, req.params.id, sessionId.toLowerCase(), choices))
  }
  return { progress, attempts, issue, submit }
}

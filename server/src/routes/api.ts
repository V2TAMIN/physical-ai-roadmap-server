import { json, Router } from 'express'
import { quizControllers } from '../controllers/quiz.ts'
import { requireUser, type VerifyUser } from '../middleware/auth.ts'
import type { QuizService } from '../services/quiz.ts'

export function apiRouter(verifyUser: VerifyUser, quiz: QuizService) {
  const api = Router()
  const controller = quizControllers(quiz)
  const authenticated = requireUser(verifyUser)
  const parseBody = json({ limit: '16kb', inflate: false })
  api.get('/health', (_req, res) => { res.json({ status: 'ok' }) })
  api.get('/me/progress', authenticated, controller.progress)
  api.get('/lessons/:id/attempts', authenticated, controller.attempts)
  api.post('/lessons/:id/quiz-sessions', authenticated, parseBody, controller.issue)
  api.post('/lessons/:id/attempts', authenticated, parseBody, controller.submit)
  return api
}

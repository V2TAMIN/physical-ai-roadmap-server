import cors from 'cors'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import type { VerifyUser } from './middleware/auth.ts'
import { ApiError, sendErrors } from './middleware/errors.ts'
import { apiRouter } from './routes/api.ts'
import type { QuizService } from './services/quiz.ts'

export function createApp(options: {
  verifyUser: VerifyUser
  quiz: QuizService
  origins: string[]
  trustProxy?: number
}) {
  const app = express()
  app.disable('x-powered-by')
  if (options.trustProxy) app.set('trust proxy', options.trustProxy)

  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    res.set('X-Content-Type-Options', 'nosniff')
    next()
  })
  app.use('/api', cors({
    origin(origin, callback) {
      if (!origin || options.origins.includes(origin)) return callback(null, Boolean(origin))
      callback(new ApiError(403, 'origin_not_allowed', '허용되지 않은 사이트입니다.'))
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
  }))
  app.use('/api', rateLimit({
    windowMs: 60_000,
    limit: 180,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => req.path === '/health',
    message: { error: { code: 'rate_limit', message: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' } },
  }))
  app.use('/api', apiRouter(options.verifyUser, options.quiz))
  app.use((_req, _res, next) => next(new ApiError(404, 'not_found', '요청하신 경로가 없습니다.')))
  app.use(sendErrors)
  return app
}

import type { RequestHandler } from 'express'
import { ApiError } from './errors.ts'

export type VerifyUser = (token: string) => Promise<string | null>
export interface UserLocals { userId: string }

export function requireUser(verifyUser: VerifyUser): RequestHandler {
  return async (req, res, next) => {
    const token = /^Bearer ([^\s,]+)$/i.exec(req.get('Authorization') ?? '')?.[1]
    const userId = token && await verifyUser(token)
    if (!userId) throw new ApiError(401, 'unauthorized', '로그인이 필요합니다. 다시 로그인해 주세요.')
    res.locals.userId = userId
    next()
  }
}

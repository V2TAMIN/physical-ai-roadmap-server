import type { ErrorRequestHandler } from 'express'

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

export const sendErrors: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) return next(error)
  if (error instanceof ApiError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } })
    return
  }
  const type = (error as { type?: string } | null)?.type
  if (type === 'entity.parse.failed' || error instanceof URIError) {
    res.status(400).json({ error: { code: 'invalid_json', message: '요청 본문 형식이 올바르지 않습니다.' } })
    return
  }
  if (type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'payload_too_large', message: '요청 본문이 너무 큽니다.' } })
    return
  }
  if (type === 'encoding.unsupported' || type === 'charset.unsupported') {
    res.status(415).json({ error: { code: 'unsupported_body', message: '지원하지 않는 요청 본문 인코딩입니다.' } })
    return
  }
  // Do not log untrusted request bodies, authorization headers, or upstream exception details.
  console.error('Unexpected API request failure')
  res.status(500).json({ error: { code: 'internal_error', message: '요청을 처리할 수 없습니다. 잠시 후 다시 시도해 주세요.' } })
}

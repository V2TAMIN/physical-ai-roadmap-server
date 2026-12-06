import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readConfig } from '../src/config.ts'
import { ApiError } from '../src/middleware/errors.ts'
import { createSupabaseRepository, supabaseClient, verifySupabaseUser } from '../src/models/supabase.ts'

const url = 'https://project.example'
const pub = 'sb_publishable_test-transport-only'
const secret = 'sb_secret_test-transport-only'
const verifiedId = '00000000-0000-0000-0000-000000000001'

test('Supabase SDK sends a user token only to Auth and scopes Data API operations', async (t) => {
  const calls: Array<{ url: URL; headers: Headers; body?: string }> = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input)
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? init.body : undefined
    calls.push({ url, headers, body })
    const token = headers.get('authorization')
    if (url.pathname === '/auth/v1/user') {
      if (token === 'Bearer invalid-token') return Response.json({ code: 'bad_jwt', message: 'Invalid JWT' }, { status: 401 })
      if (token === 'Bearer unavailable-token') return Response.json({ code: 'unexpected_failure' }, { status: 500 })
      return Response.json({ id: verifiedId })
    }
    return Response.json(url.pathname.endsWith('issue_quiz_session') ? null : [])
  })

  const verify = verifySupabaseUser(supabaseClient(url, pub))
  assert.equal(await verify('request-user-token'), verifiedId)
  assert.equal(await verify('invalid-token'), null)
  await assert.rejects(verify('unavailable-token'), (error) => error instanceof ApiError && error.status === 503)
  for (const call of calls) {
    assert.equal(call.url.pathname, '/auth/v1/user')
    assert.equal(call.headers.get('apikey'), pub)
  }
  assert.equal(calls[0].headers.get('authorization'), 'Bearer request-user-token')

  calls.length = 0
  const repository = createSupabaseRepository(supabaseClient(url, secret))
  const lessonId = 'vectors-matrices'
  const sessionId = '00000000-0000-0000-0000-000000000002'
  await repository.getProgress(verifiedId)
  await repository.getAttempts(verifiedId, lessonId)
  await repository.getAttempt(verifiedId, lessonId, sessionId)
  await repository.getSession(verifiedId, lessonId, sessionId)
  await repository.issueSession({ userId: verifiedId, lessonId, version: 'b'.repeat(64), attemptCount: 0, picks: [{ topic: 'vectors', variant: 0 }] })
  assert.equal(calls.length, 5)
  for (const [index, call] of calls.entries()) {
    assert.equal(call.headers.get('apikey'), secret)
    assert.equal(call.headers.get('authorization'), null)
    if (index < 4) assert.equal(call.url.searchParams.get('user_id'), `eq.${verifiedId}`)
    if (index > 0 && index < 4) assert.equal(call.url.searchParams.get('lesson_id'), `eq.${lessonId}`)
    if (index === 2 || index === 3) assert.equal(call.url.searchParams.get('id'), `eq.${sessionId}`)
  }
  assert.equal(calls[4].url.pathname, '/rest/v1/rpc/issue_quiz_session')
  assert.deepEqual(JSON.parse(calls[4].body!), {
    in_user: verifiedId, in_lesson: lessonId, in_version: 'b'.repeat(64), in_attempt_count: 0, in_picks: [{ topic: 'vectors', variant: 0 }],
  })
})

test('server config validates deployed HTTPS origins and key roles', () => {
  const env = { CORS_ORIGINS: 'http://localhost:5173,https://app.example/', SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: pub, SUPABASE_SECRET_KEY: secret, PORT: '10000', RENDER: 'true' }
  assert.deepEqual(readConfig(env).origins, ['http://localhost:5173', 'https://app.example'])
  assert.equal(readConfig(env).port, 10000)
  assert.equal(readConfig(env).trustProxy, 1)
  assert.throws(() => readConfig({ ...env, SUPABASE_SECRET_KEY: pub }), /SUPABASE_SECRET_KEY/)
  assert.throws(() => readConfig({ ...env, CORS_ORIGINS: 'https://*.example' }), /CORS_ORIGINS/)
  assert.throws(() => readConfig({ ...env, SUPABASE_URL: 'http://project.example' }), /SUPABASE_URL/)
})

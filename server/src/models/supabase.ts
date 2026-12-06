import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { ApiError } from '../middleware/errors.ts'
import type { VerifyUser } from '../middleware/auth.ts'
import type { Attempt, ProgressRow, QuizRepository, ReviewedAnswer, SessionRow } from './quiz.ts'

interface AttemptRow { id: string; created_at: string; answers: ReviewedAnswer[] }
interface DataError { code: string }

function attemptOf(row: AttemptRow): Attempt {
  return { id: row.id, date: row.created_at, answers: row.answers }
}

function check(error: DataError | null): void {
  if (!error) return
  switch (error.code) {
    case 'P4100': throw new ApiError(409, 'stale_session', '퀴즈가 만료되었거나 변경되었습니다. 새 퀴즈를 시작해 주세요.')
    case 'P4101': throw new ApiError(409, 'already_submitted', '이미 다른 답안으로 제출된 퀴즈입니다.')
    case 'P4102': throw new ApiError(404, 'session_not_found', '퀴즈를 찾을 수 없습니다. 새 퀴즈를 시작해 주세요.')
    case 'P4103': throw new ApiError(400, 'invalid_choices', '모든 문항에서 유효한 보기를 하나씩 선택해 주세요.')
    default: throw new Error('Quiz data request failed')
  }
}

export function supabaseClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) => {
        const timeout = AbortSignal.timeout(10_000)
        const headers = new Headers(init?.headers)
        // New Supabase API keys belong in apikey. Keep the user's JWT and the legacy JWT key fallback.
        if (key.startsWith('sb_') && headers.get('Authorization') === `Bearer ${key}`) headers.delete('Authorization')
        return fetch(input, {
          ...init,
          headers,
          redirect: 'error',
          signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
        })
      },
    },
  })
}

export function verifySupabaseUser(client: SupabaseClient): VerifyUser {
  return async (token) => {
    const { data, error } = await client.auth.getUser(token)
    if (error && (!error.status || error.status === 429 || error.status >= 500)) {
      throw new ApiError(503, 'auth_unavailable', '로그인 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.')
    }
    return error ? null : data.user?.id ?? null
  }
}

export function createSupabaseRepository(client: SupabaseClient): QuizRepository {
  const findAttempts = (userId: string, lessonId: string) => client.from('quiz_attempts')
    .select('id, created_at, answers')
    .eq('user_id', userId)
    .eq('lesson_id', lessonId)

  return {
    async getProgress(userId, lessonId) {
      const query = client.from('user_progress')
        .select('lesson_id, quiz_version, attempt_count, completed_at, remaining_count, latest_answers')
        .eq('user_id', userId)
      const { data, error } = await (lessonId ? query.eq('lesson_id', lessonId) : query)
      check(error)
      return data as ProgressRow[]
    },
    async getAttempts(userId, lessonId) {
      const attempts: Attempt[] = []
      const limit = 100
      while (true) {
        const { data, error } = await findAttempts(userId, lessonId)
          .order('attempt_no', { ascending: true }).range(attempts.length, attempts.length + limit - 1)
        check(error)
        const page = data as AttemptRow[]
        attempts.push(...page.map(attemptOf))
        if (page.length < limit) return attempts
      }
    },
    async getAttempt(userId, lessonId, sessionId) {
      const { data, error } = await findAttempts(userId, lessonId).eq('id', sessionId).maybeSingle()
      check(error)
      return data ? attemptOf(data as AttemptRow) : null
    },
    async getSession(userId, lessonId, sessionId) {
      const { data, error } = await client.from('quiz_sessions').select('id, quiz_version, picks, expires_at')
        .eq('user_id', userId).eq('lesson_id', lessonId).eq('id', sessionId).maybeSingle()
      check(error)
      return data as SessionRow | null
    },
    async issueSession({ userId, lessonId, version, attemptCount, picks }) {
      const { data, error } = await client.rpc('issue_quiz_session', {
        in_user: userId, in_lesson: lessonId, in_version: version, in_attempt_count: attemptCount, in_picks: picks,
      })
      check(error)
      return data as SessionRow | null
    },
    async submitAttempt({ userId, lessonId, sessionId, version, topics, answers }) {
      const { data, error } = await client.rpc('submit_quiz_attempt', {
        in_user: userId, in_lesson: lessonId, in_session: sessionId, in_version: version, in_topics: topics, in_answers: answers,
      })
      check(error)
      return attemptOf(data as AttemptRow)
    },
  }
}

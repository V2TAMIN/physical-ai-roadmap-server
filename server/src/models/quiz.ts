import type { Answer, Pick, Topic } from '../../../site/src/curriculum/quiz.ts'

export interface QuizBank {
  version: string
  topics: Topic[]
}

export interface Question extends Pick {
  title: string
  question: string
  choices: string[]
}

export interface ReviewedAnswer extends Question, Answer {
  section: string
  explanation: string
  correctChoice: number
}

export interface Attempt {
  id: string
  date: string
  answers: ReviewedAnswer[]
}

export interface LessonProgress {
  status: 'in_progress' | 'done'
  completedAt: string | null
  attemptCount: number
  remainingCount: number
}

export interface ProgressRow {
  lesson_id: string
  quiz_version: string
  attempt_count: number
  completed_at: string | null
  remaining_count: number
  latest_answers: Record<string, Answer>
}

export interface SessionRow {
  id: string
  quiz_version: string
  picks: Pick[]
  expires_at: string
}

export interface QuizRepository {
  getProgress(userId: string, lessonId?: string): Promise<ProgressRow[]>
  getAttempts(userId: string, lessonId: string): Promise<Attempt[]>
  getAttempt(userId: string, lessonId: string, sessionId: string): Promise<Attempt | null>
  getSession(userId: string, lessonId: string, sessionId: string): Promise<SessionRow | null>
  issueSession(input: {
    userId: string
    lessonId: string
    version: string
    attemptCount: number
    picks: Pick[]
  }): Promise<SessionRow | null>
  submitAttempt(input: {
    userId: string
    lessonId: string
    sessionId: string
    version: string
    topics: string[]
    answers: ReviewedAnswer[]
  }): Promise<Attempt>
}

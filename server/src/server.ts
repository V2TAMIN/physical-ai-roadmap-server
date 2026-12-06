import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import { loadQuizBanks } from './models/content.ts'
import { createSupabaseRepository, supabaseClient, verifySupabaseUser } from './models/supabase.ts'
import { createQuizService } from './services/quiz.ts'

const config = readConfig(process.env)
const auth = supabaseClient(config.supabaseUrl, config.publishableKey)
const repository = createSupabaseRepository(supabaseClient(config.supabaseUrl, config.secretKey))
const app = createApp({
  verifyUser: verifySupabaseUser(auth),
  quiz: createQuizService(repository, loadQuizBanks()),
  origins: config.origins,
  trustProxy: config.trustProxy,
})
app.listen(config.port, '0.0.0.0', () => console.log(`Physical AI Roadmap API listening on ${config.port}`))

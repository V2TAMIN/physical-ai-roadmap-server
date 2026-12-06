import { loadQuizBanks } from './models/content.ts'

console.log(`Validated ${loadQuizBanks().size} canonical lesson quiz banks`)

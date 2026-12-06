function validOrigin(value: string, field: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`${field} must contain absolute origins`) }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash || url.hostname.includes('*')) {
    throw new Error(`${field} must contain HTTP(S) origins only`)
  }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error(`${field} requires HTTPS for non-local hosts`)
  }
  return url.origin
}

function validKey(value: string, field: string, prefix: string, legacyRole: string) {
  if (value.startsWith(prefix) && value.length > prefix.length) return value
  try {
    const parts = value.split('.')
    if (parts.length === 3 && JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === legacyRole) return value
  } catch {
    // Legacy API keys are signed JWTs with a project-specific role.
  }
  throw new Error(`${field} must be a Supabase ${legacyRole} key`)
}

export function readConfig(env: NodeJS.ProcessEnv) {
  const port = Number(env.PORT ?? '3001')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer in 1–65535')
  const origins = (env.CORS_ORIGINS ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  if (!origins.length) throw new Error('CORS_ORIGINS is required')
  return {
    port,
    origins: [...new Set(origins.map((value) => validOrigin(value, 'CORS_ORIGINS')))],
    supabaseUrl: validOrigin(env.SUPABASE_URL ?? '', 'SUPABASE_URL'),
    publishableKey: validKey(env.SUPABASE_PUBLISHABLE_KEY ?? '', 'SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_', 'anon'),
    secretKey: validKey(env.SUPABASE_SECRET_KEY ?? '', 'SUPABASE_SECRET_KEY', 'sb_secret_', 'service_role'),
    trustProxy: env.RENDER === 'true' ? 1 : undefined,
  }
}

import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function candidate(base) {
  for (const file of [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), base]) {
    if (existsSync(file) && !file.endsWith(path.sep)) return pathToFileURL(file).href
  }
  return null
}

export async function resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) {
    const hit = candidate(path.join(root, specifier.slice(2)))
    if (hit) return next(hit, context)
  }
  if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts') && !path.extname(specifier)) {
    const hit = candidate(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier))
    if (hit) return next(hit, context)
  }
  try {
    return await next(specifier, context)
  } catch (err) {
    // CommonJS packages without an exports map (next/server) need the .js
    // that bundlers add for them.
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && /^[@a-z]/.test(specifier) && !path.extname(specifier)) {
      return next(`${specifier}.js`, context)
    }
    throw err
  }
}

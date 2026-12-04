/**
 * Lets Node run the app's TypeScript modules directly (Node 24 strips types):
 * resolves the `@/` path alias from tsconfig.json and extensionless imports.
 *
 *   node --experimental-transform-types --import ./scripts/lib/ts-alias.mjs scripts/cycle-unit.ts
 */
import { register } from 'node:module'

register('./ts-alias-hooks.mjs', import.meta.url)

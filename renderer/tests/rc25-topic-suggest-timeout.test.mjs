import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sharedApi = readFileSync(join(root, '../shared/api.ts'), 'utf8')
const topics = readFileSync(join(root, 'pages/Topics.tsx'), 'utf8')

test('RC-25：postLong 以 streaming=true 走 90s 预算，普通 post 仍保留 30s', () => {
  assert.match(sharedApi, /export async function api<T = unknown>\([^)]*streaming = false\)/)
  assert.match(sharedApi, /return await fetchResponse\([^)]*streaming\)/)
  assert.match(sharedApi, /const timeout = streaming \? 90_000 : payload instanceof FormData \? 120_000 : 30_000/)
  assert.match(sharedApi, /export const post = <T>\(p: string, b\?: unknown, signal\?: AbortSignal\) => api<T>\('POST', p, b \?\? \{\}, signal \? \{ signal \} : undefined\)/)
  assert.match(sharedApi, /export const postLong = <T>\(p: string, b\?: unknown, signal\?: AbortSignal\) => api<T>\('POST', p, b \?\? \{\}, signal \? \{ signal \} : undefined, true\)/)
})

test('RC-25：选题建议与热点选题使用 postLong，不再走 30s 的 post', () => {
  assert.match(topics, /import \{[^}]*postLong[^}]*\} from '@\/lib\/api'/)
  for (const route of ['/topics/suggest', '/topics/hot-suggest']) {
    const line = topics.split('\n').find((value) => value.includes(route))
    assert.ok(line, `${route} call line is missing`)
    assert.match(line, /postLong</, `${route} must use postLong`)
    assert.doesNotMatch(line, /\bpost</, `${route} must not use post`)
  }
})

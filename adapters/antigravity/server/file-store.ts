import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { Store } from '../../../core/index.ts'

export type ActiveSessionMeta = {
  sessionId: string
  updatedAt: number
  workspace?: string
}

export const ACTIVE_SESSION_KEY = 'active:session'
export const PENDING_PREFIX = 'pending:'

export class FileStore implements Store {
  readonly filePath: string

  constructor(dataDir: string, fileName = 'store.json') {
    this.filePath = join(dataDir, fileName)
  }

  private readAll(): Record<string, unknown> {
    if (!existsSync(this.filePath)) {
      return {}
    }
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {}
    } catch {
      return {}
    }
  }

  private writeAll(data: Record<string, unknown>): void {
    const dir = dirname(this.filePath)
    mkdirSync(dir, { recursive: true })
    const tmp = `${this.filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, this.filePath)
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    const data = this.readAll()
    return data[key] as T | undefined
  }

  async set(key: string, value: unknown): Promise<void> {
    const data = this.readAll()
    data[key] = value
    this.writeAll(data)
  }

  async delete(key: string): Promise<void> {
    const data = this.readAll()
    delete data[key]
    this.writeAll(data)
  }

  async setActiveSession(sessionId: string, workspace?: string): Promise<void> {
    const meta: ActiveSessionMeta = {
      sessionId,
      updatedAt: Date.now(),
      ...(workspace ? { workspace } : {}),
    }
    await this.set(ACTIVE_SESSION_KEY, meta)
  }

  async getActiveSession(): Promise<ActiveSessionMeta | undefined> {
    return this.get<ActiveSessionMeta>(ACTIVE_SESSION_KEY)
  }

  async clearActiveSessionIf(sessionId: string): Promise<void> {
    const active = await this.getActiveSession()
    if (active?.sessionId === sessionId) {
      await this.delete(ACTIVE_SESSION_KEY)
    }
  }

  async pushPending(sessionId: string, text: string): Promise<void> {
    const key = `${PENDING_PREFIX}${sessionId}`
    const existing = (await this.get<string[]>(key)) ?? []
    await this.set(key, [...existing, text])
  }

  async drainPending(sessionId: string): Promise<string[]> {
    const key = `${PENDING_PREFIX}${sessionId}`
    const existing = (await this.get<string[]>(key)) ?? []
    if (existing.length > 0) {
      await this.delete(key)
    }
    return existing
  }

  async clearPending(sessionId: string): Promise<void> {
    await this.delete(`${PENDING_PREFIX}${sessionId}`)
  }
}

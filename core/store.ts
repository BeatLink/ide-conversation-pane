import type { Saved } from './types.ts'

export const KEEP = 200
export const INDEX = 'saved'

export interface Store {
  get<T = unknown>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
}

export async function save_session(store: Store, id: string, saved: Saved, keep = KEEP): Promise<void> {
  const index = (await store.get<string[]>(INDEX)) ?? []
  const kept = [...index.filter(k => k !== id), id]

  for (const old of kept.slice(0, Math.max(0, kept.length - keep))) {
    await store.delete(`session:${old}`)
  }

  await store.set(`session:${id}`, saved)
  await store.set(INDEX, kept.slice(-keep))
}

export async function load_session(store: Store, id: string): Promise<Saved | undefined> {
  return store.get<Saved>(`session:${id}`)
}

export async function list_session_ids(store: Store): Promise<string[]> {
  return (await store.get<string[]>(INDEX)) ?? []
}

export async function delete_session(store: Store, id: string): Promise<void> {
  const index = (await store.get<string[]>(INDEX)) ?? []
  await store.delete(`session:${id}`)
  const next = index.filter(k => k !== id)
  if (next.length !== index.length) {
    await store.set(INDEX, next)
  }
}

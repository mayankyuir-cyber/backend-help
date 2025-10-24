type Conn = { send: (payload: string) => void }
const onlineByUser = new Map<number, Set<Conn>>()  // userId -> connections

export function addConnection(userId: number, conn: Conn) {
  if (!onlineByUser.has(userId)) onlineByUser.set(userId, new Set())
  onlineByUser.get(userId)!.add(conn)
}

export function removeConnection(userId: number, conn: Conn) {
  const set = onlineByUser.get(userId)
  if (!set) return
  set.delete(conn)
  if (set.size === 0) onlineByUser.delete(userId)
}

export function pushToUser(userId: number, event: any) {
  const set = onlineByUser.get(userId)
  if (!set) return
  const msg = JSON.stringify(event)
  for (const c of set) {
    try { c.send(msg) } catch {}
  }
}

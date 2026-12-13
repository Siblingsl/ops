// 设计稿把「系统管理 · 21 / 24 特性开启」这类页面模式写在壳层 26px 状态栏里。
// 生产壳层状态栏是全局组件，页面只能通过这个极小的订阅表登记当前模式；
// 页面卸载即清空，不会把上一页文案带到其他页面。
type PageStatusListener = (text: string | null) => void

let current: string | null = null
const listeners = new Set<PageStatusListener>()

export function setPageStatus(text: string | null) {
  if (text === current) return
  current = text
  for (const listener of listeners) listener(text)
}

export function subscribePageStatus(listener: PageStatusListener) {
  listeners.add(listener)
  listener(current)
  return () => { listeners.delete(listener) }
}
